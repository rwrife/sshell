import path from "node:path";
import {
  FsError,
  MemoryFs,
  nodeFs,
  type Fs,
  type FsAttr,
  type FsDirEntry,
  type FsFile,
  type FsFileType,
  type FsOpenFlags,
  type FsSetAttr,
  type FsStatFs,
} from "unkernel";
import {
  getAncestors,
  isDescendantOrEqual,
  joinGuestPath,
  normalizeGuestPath,
  parentGuestPath,
} from "../utils/paths.js";

export type FsChangeKind = "added" | "modified" | "deleted";

export interface FsChange {
  /** Normalized POSIX path relative to mount root without leading slash (e.g. "src/app.ts") */
  path: string;
  /** Mount-relative POSIX path with leading slash (e.g. "/src/app.ts") */
  guestPath: string;
  kind: FsChangeKind;
  entryKind: FsFileType;
  /** New bytes for added/modified regular files */
  content?: Uint8Array;
  /** Original bytes from lower for modified/deleted regular files */
  originalContent?: Uint8Array;
  /** Symlink target for added/modified symlinks */
  symlinkTarget?: string;
  /** Original symlink target from lower */
  originalSymlinkTarget?: string;
  /** POSIX mode bits (e.g. 0o644, 0o755) */
  mode?: number;
  /** Original mode bits from lower */
  originalMode?: number;
  /** Previous entry type when a path changed type (e.g. file -> dir) */
  previousEntryKind?: FsFileType;
}

export interface OverlayFsOptions {
  /** Optional custom lower Fs (defaults to read-only access over nodeFs(hostDir)) */
  lower?: Fs;
}

const READ_CHUNK_SIZE = 64 * 1024;

function buffersEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function isNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

function stripIno(attr: FsAttr): FsAttr {
  const { ino: _ino, dev: _dev, ...rest } = attr;
  return rest;
}

/**
 * Copy-on-Write filesystem implementing unkernel's Fs interface.
 *
 * Reads fall through to `lower` (strictly read-only nodeFs over hostDir),
 * while all mutations are captured in an in-memory `upper` (MemoryFs) plus
 * a `tombstones` set and an `opaqueDirs` set.
 */
export class OverlayFs implements Fs {
  readonly hostDir: string;
  private readonly lower: Fs;
  private readonly upper: MemoryFs;
  private readonly tombstones: Set<string>;
  private readonly opaqueDirs: Set<string>;

  constructor(hostDir: string, options: OverlayFsOptions = {}) {
    this.hostDir = path.resolve(hostDir);
    this.lower = options.lower ?? nodeFs(this.hostDir);
    this.upper = new MemoryFs();
    this.tombstones = new Set<string>();
    this.opaqueDirs = new Set<string>();
  }

  private norm(p: string): string {
    try {
      return normalizeGuestPath(p);
    } catch (err) {
      throw new FsError("EINVAL", err instanceof Error ? err.message : String(err));
    }
  }

  /**
   * True when `p` must NOT fall through to `lower` because `p` or an ancestor
   * was deleted (tombstoned), an ancestor directory was recreated as opaque, or
   * an ancestor was replaced by a non-directory in `upper`.
   */
  private isHiddenInLower(p: string): boolean {
    if (p === "/") return false;
    if (this.tombstones.has(p)) return true;
    for (const anc of getAncestors(p)) {
      if (this.tombstones.has(anc)) return true;
      if (this.opaqueDirs.has(anc)) return true;
      const upperAnc = this.upper.stat(anc);
      if (upperAnc && upperAnc.type !== "dir") return true;
    }
    return false;
  }

  private async lowerAttr(p: string): Promise<FsAttr | undefined> {
    try {
      return await this.lower.getattr(p);
    } catch (err) {
      if (isNotFoundError(err)) return undefined;
      throw err;
    }
  }

  private async tryGetattr(p: string): Promise<FsAttr | undefined> {
    try {
      return await this.getattr(p);
    } catch (err) {
      if (isNotFoundError(err)) return undefined;
      throw err;
    }
  }

  private async readLowerFileBytes(p: string): Promise<Uint8Array> {
    const file = await this.lower.open(p, {
      read: true,
      write: false,
      truncate: false,
      append: false,
    });
    try {
      const chunks: Uint8Array[] = [];
      let offset = 0;
      let total = 0;
      while (true) {
        const chunk = await file.read(offset, READ_CHUNK_SIZE);
        if (chunk.byteLength === 0) break;
        // Copy chunk in case backend reuses buffer
        const copy = new Uint8Array(chunk.byteLength);
        copy.set(chunk);
        chunks.push(copy);
        offset += chunk.byteLength;
        total += chunk.byteLength;
        if (chunk.byteLength < READ_CHUNK_SIZE) {
          // Probe once more if needed? No — short read on regular file indicates EOF,
          // unless partial read happened; loop until 0 bytes to be completely safe.
        }
      }
      if (chunks.length === 0) return new Uint8Array(0);
      if (chunks.length === 1) return chunks[0];
      const out = new Uint8Array(total);
      let pos = 0;
      for (const c of chunks) {
        out.set(c, pos);
        pos += c.byteLength;
      }
      return out;
    } finally {
      await file.close?.();
    }
  }

  /**
   * Ensure all ancestor directories of `p` exist in `upper`, validating that
   * the immediate parent exists and is a directory in the merged view.
   */
  private async ensureParentInUpper(p: string): Promise<void> {
    const parent = parentGuestPath(p);
    const parentAttr = await this.getattr(parent);
    if (parentAttr.type !== "dir") {
      throw new FsError("ENOTDIR", parent);
    }

    for (const anc of getAncestors(p)) {
      if (!this.upper.exists(anc)) {
        const attr = await this.lowerAttr(anc);
        this.upper.mkdir(anc, attr?.mode ?? 0o755);
      }
    }
  }

  private async copyUpFile(p: string): Promise<void> {
    if (this.upper.exists(p)) return;
    if (this.isHiddenInLower(p)) {
      throw new FsError("ENOENT", p);
    }
    const attr = await this.lowerAttr(p);
    if (!attr) {
      throw new FsError("ENOENT", p);
    }
    if (attr.type === "dir") {
      throw new FsError("EISDIR", p);
    }

    await this.ensureParentInUpper(p);

    if (attr.type === "symlink") {
      if (!this.lower.readlink) {
        throw new FsError("EOPNOTSUPP", p);
      }
      const target = await this.lower.readlink(p);
      this.upper.writeLink(p, target);
      return;
    }

    const data = await this.readLowerFileBytes(p);
    this.upper.writeFile(p, data, { mode: attr.mode ?? 0o644 });
    this.upper.setattr(p, {
      mode: attr.mode,
      atimeMs: attr.atimeMs,
      mtimeMs: attr.mtimeMs,
    });
  }

  private async copyTreeToUpper(src: string, dst: string): Promise<void> {
    const attr = await this.getattr(src);
    await this.ensureParentInUpper(dst);

    if (this.upper.exists(dst)) {
      this.upper.rm(dst, { recursive: true, force: true });
    }
    this.tombstones.delete(dst);

    if (attr.type === "file") {
      const data = this.upper.exists(src)
        ? this.upper.readFile(src)
        : await this.readLowerFileBytes(src);
      this.upper.writeFile(dst, data, { mode: attr.mode ?? 0o644 });
      this.upper.setattr(dst, {
        mode: attr.mode,
        atimeMs: attr.atimeMs,
        mtimeMs: attr.mtimeMs,
      });
      return;
    }

    if (attr.type === "symlink") {
      const target = await this.readlink(src);
      this.upper.writeLink(dst, target);
      return;
    }

    // Directory copy-up
    const hadLowerDst = (await this.lowerAttr(dst)) !== undefined;
    if (hadLowerDst) {
      this.opaqueDirs.add(dst);
    }
    // Clear any stale tombstones under dst since dst is being replaced cleanly
    for (const t of [...this.tombstones]) {
      if (isDescendantOrEqual(t, dst)) {
        this.tombstones.delete(t);
      }
    }

    this.upper.mkdir(dst, attr.mode ?? 0o755);
    const entries = await this.readdir(src);
    for (const entry of entries) {
      await this.copyTreeToUpper(
        joinGuestPath(src, entry.name),
        joinGuestPath(dst, entry.name),
      );
    }
  }

  private wrapFile(file: FsFile, allowWrite: boolean): FsFile {
    return {
      read: (offset, length) => file.read(offset, length),
      write: allowWrite && file.write ? (offset, data) => file.write!(offset, data) : undefined,
      getattr: file.getattr
        ? async () => stripIno(await file.getattr!())
        : undefined,
      setattr: allowWrite && file.setattr ? (attr) => file.setattr!(attr) : undefined,
      fsync: file.fsync ? () => file.fsync!() : undefined,
      close: file.close ? () => file.close!() : undefined,
    };
  }

  // ---- Fs interface methods ----

  async getattr(path: string): Promise<FsAttr> {
    const p = this.norm(path);
    if (this.upper.exists(p)) {
      return stripIno(this.upper.getattr(p));
    }
    if (this.isHiddenInLower(p)) {
      throw new FsError("ENOENT", p);
    }
    return stripIno(await this.lower.getattr(p));
  }

  async readdir(path: string): Promise<FsDirEntry[]> {
    const p = this.norm(path);
    const attr = await this.getattr(p);
    if (attr.type !== "dir") {
      throw new FsError("ENOTDIR", p);
    }

    const merged = new Map<string, FsDirEntry>();

    if (!this.isHiddenInLower(p) && !this.opaqueDirs.has(p)) {
      try {
        const lowerEntries = await this.lower.readdir(p);
        for (const entry of lowerEntries) {
          const childPath = joinGuestPath(p, entry.name);
          if (!this.tombstones.has(childPath)) {
            merged.set(entry.name, { name: entry.name, type: entry.type });
          }
        }
      } catch (err) {
        if (!isNotFoundError(err)) throw err;
      }
    }

    if (this.upper.exists(p)) {
      const upperEntries = this.upper.readdir(p);
      for (const entry of upperEntries) {
        merged.set(entry.name, { name: entry.name, type: entry.type });
      }
    }

    return [...merged.values()].sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
  }

  async readlink(path: string): Promise<string> {
    const p = this.norm(path);
    if (this.upper.exists(p)) {
      return this.upper.readlink(p);
    }
    if (this.isHiddenInLower(p)) {
      throw new FsError("ENOENT", p);
    }
    if (!this.lower.readlink) {
      throw new FsError("EOPNOTSUPP", p);
    }
    return await this.lower.readlink(p);
  }

  async open(path: string, flags: FsOpenFlags): Promise<FsFile> {
    const p = this.norm(path);
    const wantsWrite = flags.write || flags.truncate || flags.append;

    if (wantsWrite) {
      if (!this.upper.exists(p)) {
        if (flags.truncate) {
          if (this.isHiddenInLower(p)) {
            throw new FsError("ENOENT", p);
          }
          const attr = await this.lowerAttr(p);
          if (!attr) {
            throw new FsError("ENOENT", p);
          }
          if (attr.type === "dir") {
            throw new FsError("EISDIR", p);
          }
          await this.ensureParentInUpper(p);
          this.upper.writeFile(p, new Uint8Array(0), { mode: attr.mode ?? 0o644 });
        } else {
          await this.copyUpFile(p);
        }
      }
      const file = this.upper.open(p, flags);
      return this.wrapFile(file, true);
    }

    if (this.upper.exists(p)) {
      const file = this.upper.open(p, flags);
      return this.wrapFile(file, false);
    }

    if (this.isHiddenInLower(p)) {
      throw new FsError("ENOENT", p);
    }

    // Strictly read-only open on lower — never pass write/truncate flags to host disk
    const file = await this.lower.open(p, {
      read: true,
      write: false,
      truncate: false,
      append: false,
    });
    return this.wrapFile(file, false);
  }

  async create(path: string, mode: number): Promise<FsFile> {
    const p = this.norm(path);
    const existing = await this.tryGetattr(p);
    if (existing) {
      throw new FsError("EEXIST", p);
    }
    await this.ensureParentInUpper(p);
    this.tombstones.delete(p);
    const file = this.upper.create(p, mode);
    return this.wrapFile(file, true);
  }

  async mkdir(path: string, mode: number): Promise<void> {
    const p = this.norm(path);
    const existing = await this.tryGetattr(p);
    if (existing) {
      throw new FsError("EEXIST", p);
    }
    await this.ensureParentInUpper(p);

    const wasTombstoned = this.tombstones.has(p);
    const hadLower = (await this.lowerAttr(p)) !== undefined;
    if (wasTombstoned || hadLower) {
      this.tombstones.delete(p);
      this.opaqueDirs.add(p);
    }
    this.upper.mkdir(p, mode);
  }

  async symlink(path: string, target: string): Promise<void> {
    const p = this.norm(path);
    const existing = await this.tryGetattr(p);
    if (existing) {
      throw new FsError("EEXIST", p);
    }
    await this.ensureParentInUpper(p);
    this.tombstones.delete(p);
    this.upper.symlink(p, target);
  }

  async remove(path: string, dir: boolean): Promise<void> {
    const p = this.norm(path);
    if (p === "/") {
      throw new FsError("EBUSY", p);
    }
    const attr = await this.getattr(p);
    if (dir && attr.type !== "dir") {
      throw new FsError("ENOTDIR", p);
    }
    if (!dir && attr.type === "dir") {
      throw new FsError("EISDIR", p);
    }
    if (dir) {
      const entries = await this.readdir(p);
      if (entries.length > 0) {
        throw new FsError("ENOTEMPTY", p);
      }
    }

    if (this.upper.exists(p)) {
      this.upper.rm(p, { recursive: dir, force: true });
    }
    for (const op of [...this.opaqueDirs]) {
      if (isDescendantOrEqual(op, p)) {
        this.opaqueDirs.delete(op);
      }
    }
    this.tombstones.add(p);
  }

  async rename(from: string, to: string): Promise<void> {
    const src = this.norm(from);
    const dst = this.norm(to);
    if (src === "/" || dst === "/") {
      throw new FsError("EBUSY");
    }

    const srcAttr = await this.getattr(src);
    if (src === dst) return;

    if (srcAttr.type === "dir" && isDescendantOrEqual(dst, src)) {
      throw new FsError("EINVAL", `Cannot move directory ${src} into itself (${dst})`);
    }

    await this.ensureParentInUpper(dst);

    const dstAttr = await this.tryGetattr(dst);
    if (dstAttr) {
      if (srcAttr.type === "dir" && dstAttr.type !== "dir") {
        throw new FsError("ENOTDIR", dst);
      }
      if (srcAttr.type !== "dir" && dstAttr.type === "dir") {
        throw new FsError("EISDIR", dst);
      }
      if (dstAttr.type === "dir") {
        const dstEntries = await this.readdir(dst);
        if (dstEntries.length > 0) {
          throw new FsError("ENOTEMPTY", dst);
        }
      }
    }

    await this.copyTreeToUpper(src, dst);

    if (this.upper.exists(src)) {
      this.upper.rm(src, { recursive: true, force: true });
    }
    for (const op of [...this.opaqueDirs]) {
      if (isDescendantOrEqual(op, src)) {
        this.opaqueDirs.delete(op);
      }
    }
    this.tombstones.add(src);
  }

  async setattr(path: string, attr: FsSetAttr): Promise<void> {
    const p = this.norm(path);
    const cur = await this.getattr(p);
    if (!this.upper.exists(p)) {
      if (cur.type === "dir") {
        await this.ensureParentInUpper(p);
        this.upper.mkdir(p, cur.mode ?? 0o755);
      } else {
        await this.copyUpFile(p);
      }
    }
    this.upper.setattr(p, attr);
  }

  async statfs(): Promise<FsStatFs> {
    if (this.lower.statfs) {
      return await this.lower.statfs();
    }
    return this.upper.statfs();
  }

  // ---- Change inspection / collection ----

  /**
   * Collect all effective filesystem mutations relative to the read-only host
   * directory (`lower`). Transient files created and deleted during the session
   * and unmodified copy-up entries are filtered out.
   */
  async collectChanges(): Promise<FsChange[]> {
    const changes = new Map<string, FsChange>();

    const recordDeletedTreeFromLower = async (p: string): Promise<void> => {
      if (this.upper.exists(p)) {
        // Still exists in upper; handled by walkUpper
        return;
      }
      const lAttr = await this.lowerAttr(p);
      if (!lAttr) return;

      if (lAttr.type === "dir") {
        try {
          const entries = await this.lower.readdir(p);
          for (const entry of entries) {
            await recordDeletedTreeFromLower(joinGuestPath(p, entry.name));
          }
        } catch (err) {
          if (!isNotFoundError(err)) throw err;
        }
        if (!changes.has(p)) {
          changes.set(p, {
            path: p.slice(1),
            guestPath: p,
            kind: "deleted",
            entryKind: "dir",
            originalMode: lAttr.mode,
          });
        }
      } else if (lAttr.type === "file") {
        if (!changes.has(p)) {
          const originalContent = await this.readLowerFileBytes(p);
          changes.set(p, {
            path: p.slice(1),
            guestPath: p,
            kind: "deleted",
            entryKind: "file",
            originalContent,
            originalMode: lAttr.mode,
          });
        }
      } else if (lAttr.type === "symlink") {
        if (!changes.has(p)) {
          const originalSymlinkTarget = this.lower.readlink
            ? await this.lower.readlink(p)
            : undefined;
          changes.set(p, {
            path: p.slice(1),
            guestPath: p,
            kind: "deleted",
            entryKind: "symlink",
            originalSymlinkTarget,
            originalMode: lAttr.mode,
          });
        }
      }
    };

    const walkUpper = async (dirPath: string): Promise<void> => {
      const entries = this.upper.readdir(dirPath);
      for (const entry of entries) {
        const p = joinGuestPath(dirPath, entry.name);
        const uAttr = this.upper.getattr(p);
        const lAttr = await this.lowerAttr(p);

        if (!lAttr) {
          // Pure addition
          if (uAttr.type === "file") {
            changes.set(p, {
              path: p.slice(1),
              guestPath: p,
              kind: "added",
              entryKind: "file",
              content: this.upper.readFile(p),
              mode: uAttr.mode,
            });
          } else if (uAttr.type === "symlink") {
            changes.set(p, {
              path: p.slice(1),
              guestPath: p,
              kind: "added",
              entryKind: "symlink",
              symlinkTarget: this.upper.readlink(p),
              mode: uAttr.mode,
            });
          } else if (uAttr.type === "dir") {
            const subEntries = this.upper.readdir(p);
            if (subEntries.length === 0) {
              changes.set(p, {
                path: p.slice(1),
                guestPath: p,
                kind: "added",
                entryKind: "dir",
                mode: uAttr.mode,
              });
            } else {
              await walkUpper(p);
            }
          }
          continue;
        }

        if (lAttr.type !== uAttr.type) {
          // Entry type changed (e.g. file -> dir, dir -> file, file -> symlink)
          const base: FsChange = {
            path: p.slice(1),
            guestPath: p,
            kind: "modified",
            entryKind: uAttr.type,
            previousEntryKind: lAttr.type,
            mode: uAttr.mode,
            originalMode: lAttr.mode,
          };
          if (uAttr.type === "file") {
            base.content = this.upper.readFile(p);
          } else if (uAttr.type === "symlink") {
            base.symlinkTarget = this.upper.readlink(p);
          }
          if (lAttr.type === "file") {
            base.originalContent = await this.readLowerFileBytes(p);
          } else if (lAttr.type === "symlink" && this.lower.readlink) {
            base.originalSymlinkTarget = await this.lower.readlink(p);
          }
          changes.set(p, base);
          if (uAttr.type === "dir") {
            await walkUpper(p);
          }
          continue;
        }

        // Same type in lower and upper
        if (uAttr.type === "file") {
          const newBytes = this.upper.readFile(p);
          const oldBytes = await this.readLowerFileBytes(p);
          const newMode = (uAttr.mode ?? 0o644) & 0o777;
          const oldMode = (lAttr.mode ?? 0o644) & 0o777;
          if (!buffersEqual(newBytes, oldBytes) || newMode !== oldMode) {
            changes.set(p, {
              path: p.slice(1),
              guestPath: p,
              kind: "modified",
              entryKind: "file",
              content: newBytes,
              originalContent: oldBytes,
              mode: uAttr.mode,
              originalMode: lAttr.mode,
            });
          }
        } else if (uAttr.type === "symlink") {
          const newTarget = this.upper.readlink(p);
          const oldTarget = this.lower.readlink ? await this.lower.readlink(p) : "";
          if (newTarget !== oldTarget) {
            changes.set(p, {
              path: p.slice(1),
              guestPath: p,
              kind: "modified",
              entryKind: "symlink",
              symlinkTarget: newTarget,
              originalSymlinkTarget: oldTarget,
              mode: uAttr.mode,
              originalMode: lAttr.mode,
            });
          }
        } else if (uAttr.type === "dir") {
          await walkUpper(p);
          if (this.opaqueDirs.has(p)) {
            // Any lower descendant under an opaque dir that wasn't recreated in
            // upper was effectively deleted.
            try {
              const lowerChildren = await this.lower.readdir(p);
              for (const child of lowerChildren) {
                const childPath = joinGuestPath(p, child.name);
                if (!this.upper.exists(childPath)) {
                  await recordDeletedTreeFromLower(childPath);
                }
              }
            } catch (err) {
              if (!isNotFoundError(err)) throw err;
            }
          }
        }
      }
    };

    await walkUpper("/");

    for (const tomb of this.tombstones) {
      if (this.upper.exists(tomb)) continue;
      await recordDeletedTreeFromLower(tomb);
    }

    return [...changes.values()].sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
    );
  }
}
