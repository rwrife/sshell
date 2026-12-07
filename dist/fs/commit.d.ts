import type { FsChange, HostConflict, OverlayFs } from "./overlay-fs.js";
export declare class SecurityError extends Error {
    constructor(message: string);
}
export declare class ConflictError extends Error {
    readonly conflicts: HostConflict[];
    constructor(conflicts: HostConflict[]);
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
/**
 * Resolve a change's relative POSIX path against `hostDir`, enforcing:
 * 1. Strict containment inside `hostDir` (no `..`, absolute paths, drive letters, NUL bytes).
 * 2. No symlink escape along any existing ancestor directory.
 * 3. No overwriting through a host symlink that resolves outside `hostDir`.
 */
export declare function validateTargetPath(hostDir: string, relPath: string, options?: {
    allowEscapingTargetSymlink?: boolean;
}): Promise<{
    realHostDir: string;
    targetPath: string;
}>;
/**
 * Validate that a symlink being created inside `hostDir` does not resolve
 * outside `hostDir`.
 */
export declare function validateSymlinkTarget(hostDir: string, relPath: string, symlinkTarget: string): Promise<void>;
/**
 * Atomically write a file by writing to a sibling temporary file and renaming
 * it into place. Applies POSIX permissions on macOS/Linux; skips chmod on Windows.
 */
export declare function atomicWriteFile(targetPath: string, content: Uint8Array, mode?: number): Promise<void>;
/**
 * Validate and apply approved changes from OverlayFs to the host directory.
 * All paths are validated up front before any host disk mutation occurs.
 */
export declare function commitChanges(hostDir: string, allChanges: FsChange[], options?: CommitOptions): Promise<CommitResult>;
/**
 * High-level commit helper for a live OverlayFs session:
 * checks for external host modifications (unless `force: true`), commits
 * selected (or all) changes atomically, and synchronizes OverlayFs so
 * committed paths are no longer dirty while uncommitted paths remain in memory.
 */
export declare function commitOverlay(overlay: OverlayFs, options?: CommitOptions): Promise<CommitResult>;
