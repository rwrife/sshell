import type { FsChange } from "./overlay-fs.js";
export interface FormatOptions {
    color?: boolean;
    contextLines?: number;
}
/**
 * Heuristic check matching git's approach: a buffer is treated as binary if
 * the first 8 KiB contains a NUL byte or cannot be decoded as valid UTF-8.
 */
export declare function isBinaryBuffer(bytes: Uint8Array): boolean;
/**
 * Format a unified diff between two text strings.
 */
export declare function computeUnifiedDiff(oldText: string, newText: string, oldLabel: string, newLabel: string, options?: FormatOptions): string;
/**
 * Format the colorized change summary displayed on session exit.
 */
export declare function formatSummary(changes: FsChange[], options?: FormatOptions): string;
/**
 * Format unified diffs for all text changes (skipping binary file payloads
 * with a concise notice).
 */
export declare function formatChangesDiff(changes: FsChange[], options?: FormatOptions): string;
