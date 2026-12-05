import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { resolveHostPath } from "../utils/paths.js";
import type { FsChange, HostConflict, OverlayFs } from "./overlay-fs.js";

export class SecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecurityError";
  }
}

export class ConflictError extends Error {
  readonly conflicts: HostConflict[];
  constructor(conflicts: HostConflict[]) {
    super(
      `Host files changed during sandbox session: ${conflicts.map((c) => c.path).join(", ")}`,
    );
    this.name = "ConflictError";
    this.conflicts = conflicts;
  }
}

export interface CommitOptions {
  /** Optional subset of relative POSIX paths to commit (commits all if omitted). */
  paths?: string[];
  /** Bypass external host-modification conflict check when true. */
  force?: boolean;
}

export interface CommitResult {
  applied: number;
  added: number;
  modified: number;
  deleted: number;
  committedPaths: string[];
}

function isWithinDir(candidate: string, root: string): boolean {
  const normRoot = path.resolve(root);
  const normCandidate = path.resolve(candidate);
  if (normCandidate === normRoot) return true;
  const prefix = normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep;
  return normCandidate.startsWith(prefix);
}

function isEnoent(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === "object" &&
      (err as { code?: unknown }).code === "ENOENT",
  );
}

function isMissingOnHost(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * Resolve a change's relative POSIX path against `hostDir`, enforcing:
 * 1. Strict containment inside `hostDir` (no `..`, absolute paths, drive letters, NUL bytes).
 * 2. No symlink escape along any existing ancestor directory.
 * 3. No overwriting through a host symlink that resolves outside `hostDir`.
 */
export async function validateTargetPath(
  hostDir: string,
  relPath: string,
  options: { allowEscapingTargetSymlink?: boolean } = {},
): Promise<{ realHostDir: string; targetPath: string }> {
  const realHostDir = await fsp.realpath(path.resolve(hostDir));

  let targetPath: string;
  try {
    targetPath = resolveHostPath(realHostDir, relPath);
  } catch (err) {
    throw new SecurityError(err instanceof Error ? err.message : String(err));
  }

  if (targetPath === realHostDir) {
    throw new SecurityError(`Refusing to modify mounted root directory directly: ${relPath}`);
  }

  // Walk every ancestor component from realHostDir down to the immediate parent
  const relToRoot = path.relative(realHostDir, targetPath);
  const parts = relToRoot.split(path.sep);
  let current = realHostDir;

  for (let i = 0; i < parts.length - 1; i++) {
    current = path.join(current, parts[i]);
    let st;
    try {
      st = await fsp.lstat(current);
    } catch (err) {
      if (isMissingOnHost(err)) {
        // Remaining parent directories do not exist yet on host; safe to create
        break;
      }
      throw err;
    }

    if (st.isSymbolicLink()) {
      let resolved: string;
      try {
        resolved = await fsp.realpath(current);
      } catch {
        throw new SecurityError(
          `Refusing to traverse dangling symlink on host: ${relPath}`,
        );
      }
      if (!isWithinDir(resolved, realHostDir)) {
        throw new SecurityError(
          `Symlink escape blocked: ancestor ${current} points outside ${realHostDir} (-> ${resolved})`,
        );
      }
    }
  }

  // Inspect the target itself if it already exists on host
  if (!options.allowEscapingTargetSymlink) {
    try {
      const targetStat = await fsp.lstat(targetPath);
      if (targetStat.isSymbolicLink()) {
        const linkTarget = await fsp.readlink(targetPath);
        const resolvedLink = path.resolve(path.dirname(targetPath), linkTarget);
        let canonical = resolvedLink;
        try {
          canonical = await fsp.realpath(targetPath);
        } catch {
          // Dangling symlink: fall back to lexical resolution
        }
        if (
          !isWithinDir(resolvedLink, realHostDir) ||
          !isWithinDir(canonical, realHostDir)
        ) {
          throw new SecurityError(
            `Symlink escape blocked: target ${relPath} is a symlink pointing outside ${realHostDir}`,
          );
        }
      }
    } catch (err) {
      if (err instanceof SecurityError) throw err;
      if (!isMissingOnHost(err)) throw err;
    }
  }

  return { realHostDir, targetPath };
}

/**
 * Validate that a symlink being created inside `hostDir` does not resolve
 * outside `hostDir`.
 */
export async function validateSymlinkTarget(
  hostDir: string,
  relPath: string,
  symlinkTarget: string,
): Promise<void> {
  const { realHostDir, targetPath } = await validateTargetPath(hostDir, relPath);

  if (symlinkTarget.includes("\0")) {
    throw new SecurityError(`Invalid symlink target containing null byte for ${relPath}`);
  }

  // Reject absolute symlink targets pointing outside realHostDir
  if (path.isAbsolute(symlinkTarget) || symlinkTarget.startsWith("/")) {
    const resolved = path.resolve(symlinkTarget);
    if (!isWithinDir(resolved, realHostDir)) {
      throw new SecurityError(
        `Symlink escape blocked: symlink ${relPath} -> ${symlinkTarget} points outside ${realHostDir}`,
      );
    }
    return;
  }

  const resolved = path.resolve(path.dirname(targetPath), symlinkTarget);
  if (!isWithinDir(resolved, realHostDir)) {
    throw new SecurityError(
      `Symlink escape blocked: symlink ${relPath} -> ${symlinkTarget} escapes ${realHostDir}`,
    );
  }
}

/**
 * Atomically write a file by writing to a sibling temporary file and renaming
 * it into place. Applies POSIX permissions on macOS/Linux; skips chmod on Windows.
 */
export async function atomicWriteFile(
  targetPath: string,
  content: Uint8Array,
  mode?: number,
): Promise<void> {
  const dir = path.dirname(targetPath);
  await fsp.mkdir(dir, { recursive: true });

  const tmpName = `.sshell-tmp-${crypto.randomBytes(8).toString("hex")}`;
  const tmpPath = path.join(dir, tmpName);

  try {
    await fsp.writeFile(tmpPath, content);
    if (process.platform !== "win32" && mode !== undefined) {
      await fsp.chmod(tmpPath, mode & 0o777);
    }
    await fsp.rename(tmpPath, targetPath);
  } catch (err) {
    await fsp.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

/**
 * Atomically create or replace a symlink via a sibling temporary symlink and
 * rename (falls back to unlink + symlink on Windows where rename of symlinks
 * can fail with EPERM/EXDEV).
 */
async function atomicWriteSymlink(
  targetPath: string,
  symlinkTarget: string,
): Promise<void> {
  const dir = path.dirname(targetPath);
  await fsp.mkdir(dir, { recursive: true });

  if (process.platform === "win32") {
    await fsp.unlink(targetPath).catch((err) => {
      if (!isEnoent(err)) throw err;
    });
    await fsp.symlink(symlinkTarget, targetPath);
    return;
  }

  const tmpName = `.sshell-tmp-${crypto.randomBytes(8).toString("hex")}`;
  const tmpPath = path.join(dir, tmpName);
  try {
    await fsp.symlink(symlinkTarget, tmpPath);
    await fsp.rename(tmpPath, targetPath);
  } catch (err) {
    await fsp.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

function pathDepth(p: string): number {
  return p.split("/").filter(Boolean).length;
}

function filterChangesByPaths(
  changes: FsChange[],
  paths?: string[],
): FsChange[] {
  if (!paths) return changes;
  const wanted = new Set(paths.map((p) => p.replace(/^\/+/, "")));
  return changes.filter((c) => wanted.has(c.path));
}

/**
 * Validate and apply approved changes from OverlayFs to the host directory.
 * All paths are validated up front before any host disk mutation occurs.
 */
export async function commitChanges(
  hostDir: string,
  allChanges: FsChange[],
  options: CommitOptions = {},
): Promise<CommitResult> {
  const changes = filterChangesByPaths(allChanges, options.paths);
  const resolvedTargets = new Map<FsChange, string>();

  // Phase 1: Pre-validate every change before touching the host filesystem
  for (const change of changes) {
    // Allow unlinking a symlink itself when deleting, while still blocking
    // ancestor symlink escapes.
    const { targetPath } = await validateTargetPath(hostDir, change.path, {
      allowEscapingTargetSymlink:
        change.kind === "deleted" && change.entryKind === "symlink",
    });
    if (
      change.kind !== "deleted" &&
      change.entryKind === "symlink" &&
      change.symlinkTarget !== undefined
    ) {
      await validateSymlinkTarget(hostDir, change.path, change.symlinkTarget);
    }
    resolvedTargets.set(change, targetPath);
  }

  // Phase 2: Partition operations into safe execution order
  const typeReplacements = changes
    .filter((c) => c.kind === "modified" && c.previousEntryKind !== undefined)
    .sort((a, b) => pathDepth(a.path) - pathDepth(b.path));

  const writes = changes
    .filter(
      (c) =>
        c.kind === "added" ||
        (c.kind === "modified" && c.previousEntryKind === undefined),
    )
    .sort((a, b) => pathDepth(a.path) - pathDepth(b.path));

  const fileDeletions = changes.filter(
    (c) => c.kind === "deleted" && c.entryKind !== "dir",
  );
  const dirDeletions = changes
    .filter((c) => c.kind === "deleted" && c.entryKind === "dir")
    .sort((a, b) => pathDepth(b.path) - pathDepth(a.path));

  let added = 0;
  let modified = 0;
  let deleted = 0;

  // Apply type replacements (e.g. file -> dir or dir -> file)
  for (const change of typeReplacements) {
    const targetPath = resolvedTargets.get(change)!;
    if (change.previousEntryKind === "dir") {
      await fsp.rm(targetPath, { recursive: true, force: true });
    } else {
      await fsp.unlink(targetPath).catch((err) => {
        if (!isEnoent(err)) throw err;
      });
    }

    if (change.entryKind === "dir") {
      await fsp.mkdir(targetPath, { recursive: true });
      if (process.platform !== "win32" && change.mode !== undefined) {
        await fsp.chmod(targetPath, change.mode & 0o777);
      }
    } else if (change.entryKind === "file") {
      await atomicWriteFile(
        targetPath,
        change.content ?? new Uint8Array(0),
        change.mode,
      );
    } else if (change.entryKind === "symlink") {
      await atomicWriteSymlink(targetPath, change.symlinkTarget ?? "");
    }
    modified++;
  }

  // Apply regular additions and modifications
  for (const change of writes) {
    const targetPath = resolvedTargets.get(change)!;
    if (change.entryKind === "dir") {
      await fsp.mkdir(targetPath, { recursive: true });
      if (process.platform !== "win32" && change.mode !== undefined) {
        await fsp.chmod(targetPath, change.mode & 0o777);
      }
    } else if (change.entryKind === "file") {
      await atomicWriteFile(
        targetPath,
        change.content ?? new Uint8Array(0),
        change.mode,
      );
    } else if (change.entryKind === "symlink") {
      await atomicWriteSymlink(targetPath, change.symlinkTarget ?? "");
    }

    if (change.kind === "added") added++;
    else modified++;
  }

  // Apply file & symlink deletions first
  for (const change of fileDeletions) {
    const targetPath = resolvedTargets.get(change)!;
    await fsp.unlink(targetPath).catch((err) => {
      if (!isMissingOnHost(err)) throw err;
    });
    deleted++;
  }

  // Apply directory deletions deepest-first
  for (const change of dirDeletions) {
    const targetPath = resolvedTargets.get(change)!;
    await fsp.rmdir(targetPath).catch((err) => {
      if (!isMissingOnHost(err)) throw err;
    });
    deleted++;
  }

  return {
    applied: added + modified + deleted,
    added,
    modified,
    deleted,
    committedPaths: changes.map((c) => c.path),
  };
}

/**
 * High-level commit helper for a live OverlayFs session:
 * checks for external host modifications (unless `force: true`), commits
 * selected (or all) changes atomically, and synchronizes OverlayFs so
 * committed paths are no longer dirty while uncommitted paths remain in memory.
 */
export async function commitOverlay(
  overlay: OverlayFs,
  options: CommitOptions = {},
): Promise<CommitResult> {
  const allChanges = await overlay.collectChanges();
  const selected = filterChangesByPaths(allChanges, options.paths);

  if (selected.length === 0) {
    return { applied: 0, added: 0, modified: 0, deleted: 0, committedPaths: [] };
  }

  if (!options.force) {
    const conflicts = await overlay.detectHostConflicts(selected);
    if (conflicts.length > 0) {
      throw new ConflictError(conflicts);
    }
  }

  const result = await commitChanges(overlay.hostDir, selected);

  if (!options.paths || result.committedPaths.length === allChanges.length) {
    overlay.reset();
  } else {
    overlay.markCommitted(result.committedPaths);
  }

  return result;
}
