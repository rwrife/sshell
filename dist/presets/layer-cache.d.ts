import type { DistroName, NetworkMode } from "../backend/types.js";
import type { LaunchPreset } from "./index.js";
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
export declare function defaultLayerCacheDir(): string;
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
export declare function planPresetLayers(distro: DistroName, presets: readonly LaunchPreset[], options?: PlanLayersOptions): PlannedLayer[];
/**
 * Resolve the cached leaf layer for `(distro, presets)`, building only the
 * missing tail of the layer chain in isolated builder VMs (with no `/work`
 * mounted and no user runtime secrets).
 *
 * Returns `undefined` when the selected presets have zero setup steps.
 */
export declare function resolveOrBuildPresetLayer(options: ResolvePresetLayerOptions): Promise<ResolvedPresetLayer | undefined>;
/**
 * List cached preset layers across all distros (or filtered to one distro).
 */
export declare function listCachedLayers(options?: {
    cacheDir?: string;
    distro?: DistroName;
}): Promise<CachedLayerInfo[]>;
/**
 * Remove cached preset layers (all distros, or only `options.distro`).
 */
export declare function clearLayerCache(options?: {
    cacheDir?: string;
    distro?: DistroName;
}): Promise<{
    removedLayers: number;
    reclaimedBytes: number;
}>;
export declare function formatBytes(bytes: number): string;
/**
 * Format a human-readable summary of cached preset layers grouped by distro.
 */
export declare function formatLayerCacheList(layers: readonly CachedLayerInfo[], cacheDir?: string): string;
