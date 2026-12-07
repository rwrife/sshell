import { type Fs, type FsAttr, type FsDirEntry, type FsFile, type FsFileType, type FsOpenFlags, type FsSetAttr, type FsStatFs } from "unkernel";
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
export type OverlayEventType = "create" | "write" | "truncate" | "setattr" | "mkdir" | "symlink" | "remove" | "rename" | "reset" | "discard" | "commit" | "switch-workdir";
export interface OverlayChangeEvent {
    type: OverlayEventType;
    path: string;
    to?: string;
    timestamp: number;
}
export interface OverlayFsStats {
    upperBytes: number;
    maxUpperBytes: number;
    upperEntries: number;
    tombstones: number;
    opaqueDirs: number;
}
export interface HostConflict {
    path: string;
    reason: string;
}
export interface OverlayFsOptions {
    /** Optional custom lower Fs (defaults to read-only access over nodeFs(hostDir)) */
    lower?: Fs;
    /** Maximum in-memory upper layer size in bytes (default: 128 MiB) */
    maxUpperBytes?: number;
}
export declare const DEFAULT_MAX_UPPER_BYTES: number;
/**
 * Copy-on-Write filesystem implementing unkernel's Fs interface.
 *
 * Reads fall through to `lower` (strictly read-only nodeFs over hostDir),
 * while all mutations are captured in an in-memory `upper` (MemoryFs) plus
 * `tombstones` and `opaqueDirs` sets. Supports live change events, instant
 * reset/per-path discard, memory quota protection, and host conflict detection.
 */
export declare class OverlayFs implements Fs {
    hostDir: string;
    readonly maxUpperBytes: number;
    private lower;
    private upper;
    private readonly tombstones;
    private readonly opaqueDirs;
    private readonly listeners;
    /**
     * Baseline SHA-256 hash of lower file bytes at the moment the path was first
     * mutated in the sandbox (`null` if it did not exist in lower). Used to detect
     * external host edits made while the sandbox session was running.
     */
    private readonly baselineHashes;
    constructor(hostDir: string, options?: OverlayFsOptions);
    /** Subscribe to real-time filesystem mutations. Returns an unsubscribe function. */
    onChange(listener: (event: OverlayChangeEvent) => void): () => void;
    private emit;
    private norm;
    /**
     * True when `p` must NOT fall through to `lower` because `p` or an ancestor
     * was deleted (tombstoned), an ancestor directory was recreated as opaque, or
     * an ancestor was replaced by a non-directory in `upper`.
     */
    private isHiddenInLower;
    private lowerAttr;
    private tryGetattr;
    private recordBaseline;
    private measureUpper;
    private assertQuota;
    /** Return live memory and entry statistics for the in-memory CoW layer. */
    getStats(): OverlayFsStats;
    private readLowerFileBytes;
    /**
     * Host-side convenience helper to read a file's bytes from the merged view.
     */
    readBytes(guestPath: string): Promise<Uint8Array>;
    /**
     * Host-side convenience helper to read a UTF-8 file from the merged view.
     */
    readText(guestPath: string): Promise<string>;
    /**
     * Ensure all ancestor directories of `p` exist in `upper`, validating that
     * the immediate parent exists and is a directory in the merged view.
     */
    private ensureParentInUpper;
    private copyUpFile;
    private copyTreeToUpper;
    private wrapUpperFile;
    private wrapLowerReadOnlyFile;
    /**
     * Instantly discard all in-memory changes (upper, tombstones, opaqueDirs),
     * restoring the guest view to match the host directory without rebooting.
     */
    reset(): void;
    /**
     * Hot-swap the underlying read-only host directory backing this OverlayFs
     * and clear all in-memory overlay state. Used by desktop apps when the user
     * switches workspaces without rebooting the Linux VM.
     */
    switchHostDir(newHostDir: string, customLower?: Fs): void;
    /**
     * Discard in-memory changes for a single path (and its descendants if it is
     * a directory), restoring it to the current host disk state.
     */
    discardPath(relOrGuestPath: string): void;
    /**
     * Synchronize in-memory state after committing a subset (or all) of paths to
     * the host disk so those paths are no longer reported as dirty while any
     * uncommitted changes remain intact in memory.
     */
    markCommitted(relOrGuestPaths: string[]): void;
    private pruneRedundantUpperDirs;
    /**
     * Detect files that changed externally on the host disk since the sandbox
     * first touched them.
     */
    detectHostConflicts(changes?: FsChange[]): Promise<HostConflict[]>;
    getattr(path: string): Promise<FsAttr>;
    readdir(path: string): Promise<FsDirEntry[]>;
    readlink(path: string): Promise<string>;
    open(path: string, flags: FsOpenFlags): Promise<FsFile>;
    create(path: string, mode: number): Promise<FsFile>;
    mkdir(path: string, mode: number): Promise<void>;
    symlink(path: string, target: string): Promise<void>;
    remove(path: string, dir: boolean): Promise<void>;
    rename(from: string, to: string): Promise<void>;
    setattr(path: string, attr: FsSetAttr): Promise<void>;
    statfs(): Promise<FsStatFs>;
    /**
     * Collect all effective filesystem mutations relative to the read-only host
     * directory (`lower`). Transient files created and deleted during the session
     * and unmodified copy-up entries are filtered out.
     */
    collectChanges(): Promise<FsChange[]>;
}
