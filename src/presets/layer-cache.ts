import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createImageFromKwsparse, readKwsparse } from "unkernel";
import unkernelPkg from "unkernel/package.json" with { type: "json" };

const execFileAsync = promisify(execFile);
import {
  getBundledDataDiskTemplate,
  SandboxSession,
} from "../backend/session.js";
import type { DistroName, NetworkMode } from "../backend/types.js";
import type { LaunchPreset } from "./index.js";

const LAYER_SCHEMA_VERSION = 1;

export interface PlannedLayer {
  /** Content-addressed layer ID (24-char SHA-256 hex prefix). */
  id: string;
  /** Parent layer ID in the chain, or null for the base distro image. */
  parentId: string | null;
  /** Target Linux distro this layer belongs to (alpine, debian, ...). */
  distro: DistroName;
  /** unkernel package version whose base distro image this layer sits on. */
  unkernelVersion: string;
  /** Preset that contributed this setup step. */
  presetName: string;
  /** Human-readable step description. */
  label: string;
  /** Shell command run inside the builder VM to produce this layer. */
  command: string;
  /** Guest user that executes the build step. */
  user: "root" | "user";
  /** Timeout in milliseconds for building this layer. */
  timeoutMs: number;
  /** Absolute path to the cached sparse ext4 kwdata image. */
  imagePath: string;
  /** Absolute path to the layer JSON metadata commit marker. */
  metaPath: string;
}

export interface LayerMetadata {
  schema: number;
  id: string;
  parentId: string | null;
  distro: DistroName;
  unkernelVersion: string;
  presetName: string;
  label: string;
  user: "root" | "user";
  command: string;
  createdAt: string;
}

export interface CachedLayerInfo extends LayerMetadata {
  imagePath: string;
  metaPath: string;
  /** Actual allocated bytes on disk (sparse-aware via stat.blocks * 512). */
  diskBytes: number;
  /** Logical ext4 image size in bytes. */
  apparentBytes: number;
}

export interface PlanLayersOptions {
  cacheDir?: string;
  unkernelVersion?: string;
  /** Optional build-time env vars folded into layer IDs when present. */
  buildEnv?: Record<string, string>;
}

export interface ResolvePresetLayerOptions {
  distro: DistroName;
  presets: readonly LaunchPreset[];
  /** Network mode used only if uncached layers must be built. */
  netMode: NetworkMode;
  /** Override layer cache root directory (defaults to defaultLayerCacheDir()). */
  cacheDir?: string;
  /** Force rebuilding every layer in the chain even if cached. */
  rebuild?: boolean;
  /** Optional build-time env vars (never pass user runtime API keys here). */
  buildEnv?: Record<string, string>;
  /** Progress logger (defaults to stderr). */
  log?: (msg: string) => void;
}

export interface ResolvedPresetLayer {
  /** Cached sparse ext4 leaf layer image ready for openDisk(path, { snapshot: true }). */
  layerPath: string;
  /** Leaf layer ID. */
  layerId: string;
  /** Distro this cached layer belongs to. */
  distro: DistroName;
  /** Complete ordered layer chain for the requested presets. */
  layers: PlannedLayer[];
  /** Number of layers reused from cache without executing. */
  cachedCount: number;
  /** Number of layers freshly built in this invocation. */
  builtCount: number;
}

/**
 * Default host directory for distro-scoped preset layer images:
 *   $SSHELL_LAYER_CACHE_DIR
 *   or $SSHELL_CACHE_DIR/layers
 *   or $XDG_CACHE_HOME/sshell/layers
 *   or ~/.cache/sshell/layers
 */
export function defaultLayerCacheDir(): string {
  if (process.env.SSHELL_LAYER_CACHE_DIR) {
    return path.resolve(process.env.SSHELL_LAYER_CACHE_DIR);
  }
  if (process.env.SSHELL_CACHE_DIR) {
    return path.resolve(process.env.SSHELL_CACHE_DIR, "layers");
  }
  const xdg = process.env.XDG_CACHE_HOME;
  if (xdg) {
    return path.join(xdg, "sshell", "layers");
  }
  return path.join(os.homedir(), ".cache", "sshell", "layers");
}

function normalizeBuildEnv(
  env?: Record<string, string>,
): Array<[string, string]> | undefined {
  if (!env) return undefined;
  const entries = Object.entries(env)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return entries.length > 0 ? entries : undefined;
}

function computeLayerId(input: {
  unkernelVersion: string;
  distro: DistroName;
  parentId: string | null;
  user: "root" | "user";
  command: string;
  buildEnv?: Array<[string, string]>;
}): string {
  const payload = JSON.stringify({
    schema: LAYER_SCHEMA_VERSION,
    unkernelVersion: input.unkernelVersion,
    distro: input.distro,
    parentId: input.parentId,
    user: input.user,
    command: input.command,
    ...(input.buildEnv ? { buildEnv: input.buildEnv } : {}),
  });
  return crypto.createHash("sha256").update(payload).digest("hex").slice(0, 24);
}

/**
 * Compute the deterministic Docker-style Merkle chain of layers for a given
 * `(distro, presets)` combination.
 *
 * - Distro and unkernel version are baked into both the content hash and the
 *   on-disk directory (`v<unkernelVersion>/<distro>/<layerId>.img`) so layers
 *   for different distros (e.g. Alpine vs Debian) never collide.
 * - Duplicate identical `(user, command)` steps across combined presets (such
 *   as shared `git/curl` or `Node.js` bootstrap steps) are deduplicated in
 *   order so presets maximize shared layer cache hits.
 */
export function planPresetLayers(
  distro: DistroName,
  presets: readonly LaunchPreset[],
  options: PlanLayersOptions = {},
): PlannedLayer[] {
  const cacheRoot = options.cacheDir ?? defaultLayerCacheDir();
  const unkernelVersion = options.unkernelVersion ?? unkernelPkg.version;
  const distroDir = path.join(cacheRoot, `v${unkernelVersion}`, distro);
  const normalizedEnv = normalizeBuildEnv(options.buildEnv);

  const layers: PlannedLayer[] = [];
  const seenSteps = new Set<string>();
  let parentId: string | null = null;

  for (const preset of presets) {
    for (const step of preset.setupSteps) {
      const user: "root" | "user" = step.user ?? "user";
      const dedupeKey = `${user}\0${step.command}`;
      if (seenSteps.has(dedupeKey)) {
        continue;
      }
      seenSteps.add(dedupeKey);

      const id = computeLayerId({
        unkernelVersion,
        distro,
        parentId,
        user,
        command: step.command,
        buildEnv: normalizedEnv,
      });

      layers.push({
        id,
        parentId,
        distro,
        unkernelVersion,
        presetName: preset.name,
        label: step.label,
        command: step.command,
        user,
        timeoutMs: step.timeoutMs ?? 120_000,
        imagePath: path.join(distroDir, `${id}.img`),
        metaPath: path.join(distroDir, `${id}.json`),
      });

      parentId = id;
    }
  }

  return layers;
}

async function isValidCachedLayer(layer: PlannedLayer): Promise<boolean> {
  try {
    const [imgStat, rawMeta] = await Promise.all([
      fsp.stat(layer.imagePath),
      fsp.readFile(layer.metaPath, "utf8"),
    ]);
    if (!imgStat.isFile() || imgStat.size === 0) return false;
    const meta = JSON.parse(rawMeta) as Partial<LayerMetadata>;
    return (
      meta.schema === LAYER_SCHEMA_VERSION &&
      meta.id === layer.id &&
      meta.distro === layer.distro &&
      meta.unkernelVersion === layer.unkernelVersion
    );
  } catch {
    return false;
  }
}

async function writeAllAt(
  fh: fsp.FileHandle,
  data: Uint8Array,
  offset: number,
): Promise<void> {
  let written = 0;
  while (written < data.byteLength) {
    const res = await fh.write(
      data,
      written,
      data.byteLength - written,
      offset + written,
    );
    if (res.bytesWritten <= 0) {
      throw new Error("Short write while writing sparse layer image");
    }
    written += res.bytesWritten;
  }
}

async function markWindowsSparse(filePath: string): Promise<boolean> {
  try {
    await execFileAsync("fsutil", ["sparse", "setflag", filePath], {
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

async function queryWindowsAllocatedRanges(
  filePath: string,
  fileSize: number,
): Promise<Array<{ offset: number; length: number }> | undefined> {
  try {
    const { stdout } = await execFileAsync(
      "fsutil",
      ["sparse", "queryrange", filePath],
      { windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
    );
    const ranges: Array<{ offset: number; length: number }> = [];
    for (const line of stdout.split(/\r?\n/)) {
      const match = line.match(/0x([0-9a-f]+).*?0x([0-9a-f]+)/i);
      if (!match) continue;
      const offset = Number.parseInt(match[1], 16);
      const length = Number.parseInt(match[2], 16);
      if (!Number.isFinite(offset) || !Number.isFinite(length) || length <= 0) {
        continue;
      }
      if (offset >= fileSize) continue;
      ranges.push({
        offset,
        length: Math.min(length, fileSize - offset),
      });
    }
    return ranges.length > 0 ? ranges : undefined;
  } catch {
    return undefined;
  }
}

async function cloneSparseWindows(
  src: string,
  dest: string,
): Promise<boolean> {
  const srcStat = await fsp.stat(src);
  const ranges = await queryWindowsAllocatedRanges(src, srcStat.size);
  if (!ranges) return false;

  const emptyFh = await fsp.open(dest, "w");
  await emptyFh.close();
  if (!(await markWindowsSparse(dest))) {
    await fsp.rm(dest, { force: true }).catch(() => {});
    return false;
  }

  const inFh = await fsp.open(src, "r");
  const outFh = await fsp.open(dest, "r+");
  try {
    await outFh.truncate(srcStat.size);
    const CHUNK = 1024 * 1024;
    const buf = Buffer.allocUnsafe(CHUNK);
    for (const range of ranges) {
      let remaining = range.length;
      let pos = range.offset;
      while (remaining > 0) {
        const toRead = Math.min(CHUNK, remaining);
        const { bytesRead } = await inFh.read(buf, 0, toRead, pos);
        if (bytesRead <= 0) break;
        await writeAllAt(outFh, buf.subarray(0, bytesRead), pos);
        pos += bytesRead;
        remaining -= bytesRead;
      }
    }
    await outFh.datasync();
    return true;
  } catch {
    await fsp.rm(dest, { force: true }).catch(() => {});
    return false;
  } finally {
    await inFh.close().catch(() => {});
    await outFh.close().catch(() => {});
  }
}

/**
 * Copy a cached parent layer image into a new writable build image while
 * preserving sparseness (the ext4 template has a 4 GiB logical size with only
 * ~2 MiB allocated):
 * - macOS APFS: zero-copy `clonefile(2)` via `cp -c`
 * - Btrfs / XFS: zero-copy CoW reflink (`COPYFILE_FICLONE_FORCE`)
 * - Linux ext4 / tmpfs: `cp --sparse=always` (kernel `SEEK_DATA`/`SEEK_HOLE`)
 * - Windows NTFS: `fsutil sparse queryrange` + `fsutil sparse setflag`
 * - Fallback: standard `fsp.copyFile`
 *
 * Plain `COPYFILE_FICLONE` must not be used: libuv silently degrades it to a
 * full non-sparse copy, which skips every sparse path above, costs 4 GiB of
 * disk per layer, and makes Windows builders zero-fill NTFS on write.
 */
async function cloneLayerImage(src: string, dest: string): Promise<void> {
  if (process.platform === "darwin") {
    // Node's COPYFILE_FICLONE does not clone on macOS: it silently falls back
    // to a full, non-sparse 4 GiB copy. `cp -c` uses clonefile(2) on APFS.
    try {
      await execFileAsync("cp", ["-c", "--", src, dest]);
      return;
    } catch {
      await fsp.rm(dest, { force: true }).catch(() => {});
    }
  }

  try {
    await fsp.copyFile(src, dest, fs.constants.COPYFILE_FICLONE_FORCE);
    return;
  } catch {
    // Reflink unavailable on this filesystem; fall through to sparse copy
  }

  if (process.platform === "linux") {
    try {
      await execFileAsync("cp", ["--sparse=always", "--", src, dest]);
      return;
    } catch {
      await fsp.rm(dest, { force: true }).catch(() => {});
    }
  } else if (process.platform === "win32") {
    if (await cloneSparseWindows(src, dest)) {
      return;
    }
  }

  await fsp.copyFile(src, dest);
}

async function createBaseDataDisk(dest: string): Promise<void> {
  const template = await getBundledDataDiskTemplate();
  if (process.platform === "win32") {
    // Mark the file sparse on NTFS BEFORE truncating to 4 GiB so Windows does
    // not physically zero-fill 4 GiB on disk for ~2 MiB of ext4 metadata.
    const emptyFh = await fsp.open(dest, "w");
    await emptyFh.close();
    if (await markWindowsSparse(dest)) {
      const img = await readKwsparse(template);
      const fh = await fsp.open(dest, "r+");
      try {
        await fh.truncate(img.size);
        for (let i = 0; i < img.indices.length; i++) {
          await writeAllAt(fh, img.block(i), img.indices[i] * img.blockSize);
        }
        await fh.datasync();
        return;
      } catch (err) {
        await fsp.rm(dest, { force: true }).catch(() => {});
        throw err;
      } finally {
        await fh.close().catch(() => {});
      }
    }
    await fsp.rm(dest, { force: true }).catch(() => {});
  }
  await createImageFromKwsparse(dest, template);
}

/**
 * Resolve the cached leaf layer for `(distro, presets)`, building only the
 * missing tail of the layer chain in isolated builder VMs (with no `/work`
 * mounted and no user runtime secrets).
 *
 * Returns `undefined` when the selected presets have zero setup steps.
 */
export async function resolveOrBuildPresetLayer(
  options: ResolvePresetLayerOptions,
): Promise<ResolvedPresetLayer | undefined> {
  const log =
    options.log ?? ((msg: string) => process.stderr.write(`${msg}\n`));
  const layers = planPresetLayers(options.distro, options.presets, {
    cacheDir: options.cacheDir,
    buildEnv: options.buildEnv,
  });

  if (layers.length === 0) {
    return undefined;
  }

  // Ensure the distro-specific layer directory exists
  await fsp.mkdir(path.dirname(layers[0].imagePath), { recursive: true });

  // Walk from leaf backward to find the deepest cached layer in the chain
  let deepestHit = -1;
  if (!options.rebuild) {
    for (let i = layers.length - 1; i >= 0; i--) {
      if (await isValidCachedLayer(layers[i])) {
        deepestHit = i;
        break;
      }
    }
  }

  const leaf = layers[layers.length - 1];
  const presetNames = options.presets.map((p) => p.name).join(",");

  if (deepestHit === layers.length - 1) {
    log(
      `[cache:${options.distro}] Reusing cached layer ${leaf.id.slice(0, 12)} (${presetNames})`,
    );
    return {
      layerPath: leaf.imagePath,
      layerId: leaf.id,
      distro: options.distro,
      layers,
      cachedCount: layers.length,
      builtCount: 0,
    };
  }

  const cachedCount = deepestHit + 1;
  const builtCount = layers.length - cachedCount;

  if (cachedCount > 0) {
    const base = layers[deepestHit];
    log(
      `[cache:${options.distro}] Reusing ${cachedCount}/${layers.length} cached layer${cachedCount === 1 ? "" : "s"} (base ${base.id.slice(0, 12)}); building ${builtCount} new layer${builtCount === 1 ? "" : "s"}...`,
    );
  } else {
    log(
      `[cache:${options.distro}] Building ${builtCount} layer${builtCount === 1 ? "" : "s"} for ${presetNames} (cached for future runs)...`,
    );
  }

  for (let i = cachedCount; i < layers.length; i++) {
    const layer = layers[i];
    const tmpTag = `${process.pid}.${crypto.randomBytes(6).toString("hex")}`;
    const tmpImgPath = `${layer.imagePath}.${tmpTag}.tmp`;
    const tmpMetaPath = `${layer.metaPath}.${tmpTag}.tmp`;

    try {
      if (i === 0) {
        await createBaseDataDisk(tmpImgPath);
      } else {
        await cloneLayerImage(layers[i - 1].imagePath, tmpImgPath);
      }

      log(
        `[layer ${i + 1}/${layers.length} ${options.distro}:${layer.id.slice(0, 12)}] ${layer.label}...`,
      );

      // Boot a clean builder VM with NO host workspace mounted so project
      // files can never leak into the shared layer cache.
      const builder = await SandboxSession.start({
        distro: options.distro,
        netMode: options.netMode,
        dataDiskPath: tmpImgPath,
        dataDiskSnapshot: false,
      });

      try {
        const res = await builder.exec("/bin/sh", ["-c", layer.command], {
          user: layer.user,
          ...(options.buildEnv ? { env: options.buildEnv } : {}),
          timeout: layer.timeoutMs,
        });
        if ((res.exitCode ?? 1) !== 0) {
          const detail = (res.stderr || res.stdout || "").trim();
          const offlineHint =
            options.netMode === "none"
              ? " (layer is not cached yet and --net=none blocked downloads)"
              : "";
          throw new Error(
            `Preset "${layer.presetName}" failed building layer ${layer.id.slice(0, 12)} (${options.distro}) during "${layer.label}" (exit ${res.exitCode})${offlineHint}${detail ? `:\n${detail}` : ""}`,
          );
        }
        // Flush ext4 journal & dirty pages cleanly to the FileDisk before stopping
        await builder.sync();
      } finally {
        await builder.stop();
      }

      const meta: LayerMetadata = {
        schema: LAYER_SCHEMA_VERSION,
        id: layer.id,
        parentId: layer.parentId,
        distro: layer.distro,
        unkernelVersion: layer.unkernelVersion,
        presetName: layer.presetName,
        label: layer.label,
        user: layer.user,
        command: layer.command,
        createdAt: new Date().toISOString(),
      };

      // Atomically commit .img first, then .json (which serves as the validity marker)
      await fsp.rename(tmpImgPath, layer.imagePath);
      await fsp.writeFile(tmpMetaPath, `${JSON.stringify(meta, null, 2)}\n`, "utf8");
      await fsp.rename(tmpMetaPath, layer.metaPath);
    } catch (err) {
      await fsp.rm(tmpImgPath, { force: true }).catch(() => {});
      await fsp.rm(tmpMetaPath, { force: true }).catch(() => {});
      throw err;
    }
  }

  return {
    layerPath: leaf.imagePath,
    layerId: leaf.id,
    distro: options.distro,
    layers,
    cachedCount,
    builtCount,
  };
}

/**
 * Return allocated on-disk bytes for a sparse image file (`blocks * 512` on
 * POSIX filesystems, falling back to `size` on platforms without `blocks`).
 */
function allocatedDiskBytes(stat: fs.Stats): number {
  if (typeof stat.blocks === "number" && stat.blocks >= 0) {
    return Math.min(stat.size, stat.blocks * 512);
  }
  return stat.size;
}

/**
 * List cached preset layers across all distros (or filtered to one distro).
 */
export async function listCachedLayers(
  options: { cacheDir?: string; distro?: DistroName } = {},
): Promise<CachedLayerInfo[]> {
  const cacheRoot = options.cacheDir ?? defaultLayerCacheDir();
  let versionDirs: fs.Dirent[];
  try {
    versionDirs = await fsp.readdir(cacheRoot, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }

  const results: CachedLayerInfo[] = [];

  for (const vDir of versionDirs) {
    if (!vDir.isDirectory()) continue;
    const vPath = path.join(cacheRoot, vDir.name);
    let distroDirs: fs.Dirent[];
    try {
      distroDirs = await fsp.readdir(vPath, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const dDir of distroDirs) {
      if (!dDir.isDirectory()) continue;
      if (options.distro && dDir.name !== options.distro) continue;
      const dPath = path.join(vPath, dDir.name);

      let entries: fs.Dirent[];
      try {
        entries = await fsp.readdir(dPath, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
        const metaPath = path.join(dPath, entry.name);
        const imagePath = metaPath.slice(0, -".json".length) + ".img";
        try {
          const [raw, stat] = await Promise.all([
            fsp.readFile(metaPath, "utf8"),
            fsp.stat(imagePath),
          ]);
          const meta = JSON.parse(raw) as LayerMetadata;
          if (!meta.id || !meta.distro) continue;
          results.push({
            ...meta,
            imagePath,
            metaPath,
            diskBytes: allocatedDiskBytes(stat),
            apparentBytes: stat.size,
          });
        } catch {
          // Ignore orphaned or corrupted metadata entries
        }
      }
    }
  }

  results.sort((a, b) => {
    if (a.distro !== b.distro) return a.distro.localeCompare(b.distro);
    return b.createdAt.localeCompare(a.createdAt);
  });
  return results;
}

/**
 * Remove cached preset layers (all distros, or only `options.distro`).
 */
export async function clearLayerCache(
  options: { cacheDir?: string; distro?: DistroName } = {},
): Promise<{ removedLayers: number; reclaimedBytes: number }> {
  const layers = await listCachedLayers(options);
  let removedLayers = 0;
  let reclaimedBytes = 0;

  for (const layer of layers) {
    reclaimedBytes += layer.diskBytes;
    await fsp.rm(layer.imagePath, { force: true }).catch(() => {});
    await fsp.rm(layer.metaPath, { force: true }).catch(() => {});
    removedLayers++;
  }

  // Also sweep any leftover .tmp files or empty distro directories
  const cacheRoot = options.cacheDir ?? defaultLayerCacheDir();
  try {
    const versionDirs = await fsp.readdir(cacheRoot, { withFileTypes: true });
    for (const vDir of versionDirs) {
      if (!vDir.isDirectory()) continue;
      const vPath = path.join(cacheRoot, vDir.name);
      const distroDirs = await fsp.readdir(vPath, { withFileTypes: true });
      for (const dDir of distroDirs) {
        if (!dDir.isDirectory()) continue;
        if (options.distro && dDir.name !== options.distro) continue;
        const dPath = path.join(vPath, dDir.name);
        await fsp.rm(dPath, { recursive: true, force: true }).catch(() => {});
      }
      const remaining = await fsp.readdir(vPath).catch(() => []);
      if (remaining.length === 0) {
        await fsp.rmdir(vPath).catch(() => {});
      }
    }
  } catch {
    // Cache directory may not exist
  }

  return { removedLayers, reclaimedBytes };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

/**
 * Format a human-readable summary of cached preset layers grouped by distro.
 */
export function formatLayerCacheList(
  layers: readonly CachedLayerInfo[],
  cacheDir: string = defaultLayerCacheDir(),
): string {
  if (layers.length === 0) {
    return (
      `No cached preset layers found in ${cacheDir}.\n` +
      `Layers are cached automatically when you run \`sshell --preset <name>\`.\n`
    );
  }

  const byDistro = new Map<string, CachedLayerInfo[]>();
  let totalDisk = 0;
  for (const layer of layers) {
    totalDisk += layer.diskBytes;
    const list = byDistro.get(layer.distro) ?? [];
    list.push(layer);
    byDistro.set(layer.distro, list);
  }

  const lines: string[] = [
    `Cached preset layers (${cacheDir}):`,
    "",
  ];

  for (const [distro, items] of byDistro) {
    const distroTotal = items.reduce((sum, item) => sum + item.diskBytes, 0);
    lines.push(
      `  [${distro}] (${items.length} layer${items.length === 1 ? "" : "s"}, ${formatBytes(distroTotal)} on disk)`,
    );
    for (const item of items) {
      const id = item.id.slice(0, 12);
      const size = formatBytes(item.diskBytes).padStart(9);
      const preset = item.presetName.padEnd(11);
      lines.push(`    ${id}  ${size}  ${preset}  ${item.label}`);
    }
    lines.push("");
  }

  lines.push(
    `Total: ${layers.length} layer${layers.length === 1 ? "" : "s"}, ${formatBytes(totalDisk)} on disk (sparse ext4 images).`,
    "Run `sshell cache clear` (or `sshell cache clear --distro alpine`) to reclaim space.",
  );

  return `${lines.join("\n")}\n`;
}
