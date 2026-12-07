export declare const GUEST_WORK_DIR = "/work";
/**
 * Normalize a guest POSIX path to an absolute, canonical POSIX path without
 * trailing slashes (except for root "/"). Rejects null bytes.
 */
export declare function normalizeGuestPath(input: string): string;
/**
 * Strip a guest mount prefix (default "/work") from a guest path, returning a
 * normalized mount-relative POSIX path starting with "/".
 */
export declare function stripWorkPrefix(guestPath: string, mountPoint?: string): string;
/**
 * Convert a normalized guest path (with or without "/work" prefix) into a
 * relative POSIX path without a leading slash ("" for root).
 */
export declare function guestPathToRelative(guestPath: string, mountPoint?: string): string;
/**
 * Join a parent normalized POSIX path and a child entry name.
 */
export declare function joinGuestPath(parent: string, name: string): string;
/**
 * Return the parent directory of a normalized POSIX path.
 * Parent of "/" is "/".
 */
export declare function parentGuestPath(guestPath: string): string;
/**
 * Return all strict ancestor directories of a POSIX path, excluding "/" and
 * the path itself, ordered from shallowest to deepest.
 * Example: "/a/b/c" -> ["/a", "/a/b"]
 */
export declare function getAncestors(guestPath: string): string[];
/**
 * Return true if `candidate` equals `ancestor` or is a descendant of `ancestor`.
 */
export declare function isDescendantOrEqual(candidate: string, ancestor: string): boolean;
/**
 * Convert a host OS path into a POSIX-style path with forward slashes.
 */
export declare function toPosixPath(hostPath: string): string;
/**
 * Safely resolve a relative POSIX path against a host directory.
 * Rejects path traversal (".."), absolute paths, null bytes, Windows drive
 * specifiers, and anything resolving outside `hostDir`.
 */
export declare function resolveHostPath(hostDir: string, relPosixPath: string): string;
