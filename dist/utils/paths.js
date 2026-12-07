import path from "node:path";
export const GUEST_WORK_DIR = "/work";
/**
 * Normalize a guest POSIX path to an absolute, canonical POSIX path without
 * trailing slashes (except for root "/"). Rejects null bytes.
 */
export function normalizeGuestPath(input) {
    if (input.includes("\0")) {
        throw new Error(`Invalid path containing null byte: ${JSON.stringify(input)}`);
    }
    const withSlashes = input.replace(/\\/g, "/");
    const prefixed = withSlashes.startsWith("/") ? withSlashes : `/${withSlashes}`;
    let normalized = path.posix.normalize(prefixed);
    if (normalized.length > 1 && normalized.endsWith("/")) {
        normalized = normalized.slice(0, -1);
    }
    return normalized;
}
/**
 * Strip a guest mount prefix (default "/work") from a guest path, returning a
 * normalized mount-relative POSIX path starting with "/".
 */
export function stripWorkPrefix(guestPath, mountPoint = GUEST_WORK_DIR) {
    const normPath = normalizeGuestPath(guestPath);
    const normMount = normalizeGuestPath(mountPoint);
    if (normMount === "/") {
        return normPath;
    }
    if (normPath === normMount) {
        return "/";
    }
    if (normPath.startsWith(`${normMount}/`)) {
        return normPath.slice(normMount.length);
    }
    return normPath;
}
/**
 * Convert a normalized guest path (with or without "/work" prefix) into a
 * relative POSIX path without a leading slash ("" for root).
 */
export function guestPathToRelative(guestPath, mountPoint = GUEST_WORK_DIR) {
    const stripped = stripWorkPrefix(guestPath, mountPoint);
    return stripped === "/" ? "" : stripped.slice(1);
}
/**
 * Join a parent normalized POSIX path and a child entry name.
 */
export function joinGuestPath(parent, name) {
    const normParent = normalizeGuestPath(parent);
    if (normParent === "/") {
        return `/${name}`;
    }
    return `${normParent}/${name}`;
}
/**
 * Return the parent directory of a normalized POSIX path.
 * Parent of "/" is "/".
 */
export function parentGuestPath(guestPath) {
    const norm = normalizeGuestPath(guestPath);
    if (norm === "/")
        return "/";
    const idx = norm.lastIndexOf("/");
    return idx <= 0 ? "/" : norm.slice(0, idx);
}
/**
 * Return all strict ancestor directories of a POSIX path, excluding "/" and
 * the path itself, ordered from shallowest to deepest.
 * Example: "/a/b/c" -> ["/a", "/a/b"]
 */
export function getAncestors(guestPath) {
    const norm = normalizeGuestPath(guestPath);
    if (norm === "/")
        return [];
    const parts = norm.slice(1).split("/");
    const ancestors = [];
    let current = "";
    for (let i = 0; i < parts.length - 1; i++) {
        current += `/${parts[i]}`;
        ancestors.push(current);
    }
    return ancestors;
}
/**
 * Return true if `candidate` equals `ancestor` or is a descendant of `ancestor`.
 */
export function isDescendantOrEqual(candidate, ancestor) {
    const normCandidate = normalizeGuestPath(candidate);
    const normAncestor = normalizeGuestPath(ancestor);
    if (normAncestor === "/")
        return true;
    return (normCandidate === normAncestor ||
        normCandidate.startsWith(`${normAncestor}/`));
}
/**
 * Convert a host OS path into a POSIX-style path with forward slashes.
 */
export function toPosixPath(hostPath) {
    return hostPath.split(path.sep).join("/").replace(/\\/g, "/");
}
/**
 * Safely resolve a relative POSIX path against a host directory.
 * Rejects path traversal (".."), absolute paths, null bytes, Windows drive
 * specifiers, and anything resolving outside `hostDir`.
 */
export function resolveHostPath(hostDir, relPosixPath) {
    const resolvedRoot = path.resolve(hostDir);
    if (relPosixPath.includes("\0")) {
        throw new Error(`Invalid path containing null byte: ${JSON.stringify(relPosixPath)}`);
    }
    // Strip a single leading "/" if a normalized mount path was passed, but reject
    // raw traversal or drive-letter escapes.
    let cleaned = relPosixPath;
    if (cleaned.startsWith("/")) {
        cleaned = cleaned.slice(1);
    }
    if (cleaned === "") {
        return resolvedRoot;
    }
    if (cleaned.includes("\\")) {
        throw new Error(`Invalid path containing backslash: ${JSON.stringify(relPosixPath)}`);
    }
    const segments = cleaned.split("/");
    for (const seg of segments) {
        if (seg === "" || seg === "." || seg === "..") {
            throw new Error(`Path traversal or invalid segment in ${JSON.stringify(relPosixPath)}`);
        }
        if (/^[a-zA-Z]:/.test(seg)) {
            throw new Error(`Drive specifier not allowed in guest path: ${JSON.stringify(relPosixPath)}`);
        }
    }
    const candidate = path.resolve(resolvedRoot, ...segments);
    const rootWithSep = resolvedRoot.endsWith(path.sep)
        ? resolvedRoot
        : resolvedRoot + path.sep;
    if (candidate !== resolvedRoot && !candidate.startsWith(rootWithSep)) {
        throw new Error(`Path escapes host directory: ${JSON.stringify(relPosixPath)} -> ${candidate}`);
    }
    return candidate;
}
//# sourceMappingURL=paths.js.map