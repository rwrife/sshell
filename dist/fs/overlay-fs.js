import crypto from "node:crypto";
import path from "node:path";
import { FsError, MemoryFs, nodeFs, } from "unkernel";
import { getAncestors, isDescendantOrEqual, joinGuestPath, normalizeGuestPath, parentGuestPath, } from "../utils/paths.js";
const READ_CHUNK_SIZE = 64 * 1024;
export const DEFAULT_MAX_UPPER_BYTES = 128 * 1024 * 1024;
function buffersEqual(a, b) {
    if (a.byteLength !== b.byteLength)
        return false;
    for (let i = 0; i < a.byteLength; i++) {
        if (a[i] !== b[i])
            return false;
    }
    return true;
}
function sha256Hex(bytes) {
    return crypto.createHash("sha256").update(bytes).digest("hex");
}
function isNotFoundError(err) {
    if (!err || typeof err !== "object")
        return false;
    const code = err.code;
    return code === "ENOENT" || code === "ENOTDIR";
}
function stripIno(attr) {
    const { ino: _ino, dev: _dev, ...rest } = attr;
    return rest;
}
/**
 * Copy-on-Write filesystem implementing unkernel's Fs interface.
 *
 * Reads fall through to `lower` (strictly read-only nodeFs over hostDir),
 * while all mutations are captured in an in-memory `upper` (MemoryFs) plus
 * `tombstones` and `opaqueDirs` sets. Supports live change events, instant
 * reset/per-path discard, memory quota protection, and host conflict detection.
 */
export class OverlayFs {
    hostDir;
    maxUpperBytes;
    lower;
    upper;
    tombstones;
    opaqueDirs;
    listeners;
    /**
     * Baseline SHA-256 hash of lower file bytes at the moment the path was first
     * mutated in the sandbox (`null` if it did not exist in lower). Used to detect
     * external host edits made while the sandbox session was running.
     */
    baselineHashes;
    constructor(hostDir, options = {}) {
        this.hostDir = path.resolve(hostDir);
        this.maxUpperBytes = options.maxUpperBytes ?? DEFAULT_MAX_UPPER_BYTES;
        this.lower = options.lower ?? nodeFs(this.hostDir);
        this.upper = new MemoryFs();
        this.tombstones = new Set();
        this.opaqueDirs = new Set();
        this.listeners = new Set();
        this.baselineHashes = new Map();
    }
    /** Subscribe to real-time filesystem mutations. Returns an unsubscribe function. */
    onChange(listener) {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }
    emit(type, p, to) {
        const event = {
            type,
            path: p,
            ...(to !== undefined ? { to } : {}),
            timestamp: Date.now(),
        };
        for (const listener of this.listeners) {
            try {
                listener(event);
            }
            catch {
                // Never allow observer errors to disrupt guest filesystem syscalls
            }
        }
    }
    norm(p) {
        try {
            return normalizeGuestPath(p);
        }
        catch (err) {
            throw new FsError("EINVAL", err instanceof Error ? err.message : String(err));
        }
    }
    /**
     * True when `p` must NOT fall through to `lower` because `p` or an ancestor
     * was deleted (tombstoned), an ancestor directory was recreated as opaque, or
     * an ancestor was replaced by a non-directory in `upper`.
     */
    isHiddenInLower(p) {
        if (p === "/")
            return false;
        if (this.tombstones.has(p))
            return true;
        for (const anc of getAncestors(p)) {
            if (this.tombstones.has(anc))
                return true;
            if (this.opaqueDirs.has(anc))
                return true;
            const upperAnc = this.upper.stat(anc);
            if (upperAnc && upperAnc.type !== "dir")
                return true;
        }
        return false;
    }
    async lowerAttr(p) {
        try {
            return await this.lower.getattr(p);
        }
        catch (err) {
            if (isNotFoundError(err))
                return undefined;
            throw err;
        }
    }
    async tryGetattr(p) {
        try {
            return await this.getattr(p);
        }
        catch (err) {
            if (isNotFoundError(err))
                return undefined;
            throw err;
        }
    }
    async recordBaseline(p, knownLowerBytes) {
        if (this.baselineHashes.has(p))
            return;
        if (knownLowerBytes !== undefined) {
            this.baselineHashes.set(p, sha256Hex(knownLowerBytes));
            return;
        }
        const attr = await this.lowerAttr(p);
        if (!attr) {
            this.baselineHashes.set(p, null);
            return;
        }
        if (attr.type === "file") {
            const bytes = await this.readLowerFileBytes(p);
            this.baselineHashes.set(p, sha256Hex(bytes));
        }
    }
    measureUpper() {
        let bytes = 0;
        let entries = 0;
        const walk = (dir) => {
            for (const entry of this.upper.readdir(dir)) {
                entries++;
                const child = joinGuestPath(dir, entry.name);
                const attr = this.upper.getattr(child);
                if (attr.type === "file") {
                    bytes += attr.size ?? 0;
                }
                else if (attr.type === "dir") {
                    walk(child);
                }
            }
        };
        walk("/");
        return { bytes, entries };
    }
    assertQuota(additionalBytes) {
        if (additionalBytes <= 0 || !Number.isFinite(this.maxUpperBytes))
            return;
        const { bytes } = this.measureUpper();
        if (bytes + additionalBytes > this.maxUpperBytes) {
            throw new FsError("ENOSPC", `OverlayFs memory limit (${this.maxUpperBytes} bytes) exceeded`);
        }
    }
    /** Return live memory and entry statistics for the in-memory CoW layer. */
    getStats() {
        const { bytes, entries } = this.measureUpper();
        return {
            upperBytes: bytes,
            maxUpperBytes: this.maxUpperBytes,
            upperEntries: entries,
            tombstones: this.tombstones.size,
            opaqueDirs: this.opaqueDirs.size,
        };
    }
    async readLowerFileBytes(p) {
        const file = await this.lower.open(p, {
            read: true,
            write: false,
            truncate: false,
            append: false,
        });
        try {
            const chunks = [];
            let offset = 0;
            let total = 0;
            while (true) {
                const chunk = await file.read(offset, READ_CHUNK_SIZE);
                if (chunk.byteLength === 0)
                    break;
                const copy = new Uint8Array(chunk.byteLength);
                copy.set(chunk);
                chunks.push(copy);
                offset += chunk.byteLength;
                total += chunk.byteLength;
            }
            if (chunks.length === 0)
                return new Uint8Array(0);
            if (chunks.length === 1)
                return chunks[0];
            const out = new Uint8Array(total);
            let pos = 0;
            for (const c of chunks) {
                out.set(c, pos);
                pos += c.byteLength;
            }
            return out;
        }
        finally {
            await file.close?.();
        }
    }
    /**
     * Host-side convenience helper to read a file's bytes from the merged view.
     */
    async readBytes(guestPath) {
        const p = this.norm(guestPath);
        if (this.upper.exists(p)) {
            return this.upper.readFile(p);
        }
        if (this.isHiddenInLower(p)) {
            throw new FsError("ENOENT", p);
        }
        return await this.readLowerFileBytes(p);
    }
    /**
     * Host-side convenience helper to read a UTF-8 file from the merged view.
     */
    async readText(guestPath) {
        return new TextDecoder("utf-8").decode(await this.readBytes(guestPath));
    }
    /**
     * Ensure all ancestor directories of `p` exist in `upper`, validating that
     * the immediate parent exists and is a directory in the merged view.
     */
    async ensureParentInUpper(p) {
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
    async copyUpFile(p) {
        if (this.upper.exists(p))
            return;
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
        this.assertQuota(data.byteLength);
        await this.recordBaseline(p, data);
        this.upper.writeFile(p, data, { mode: attr.mode ?? 0o644 });
        this.upper.setattr(p, {
            mode: attr.mode,
            atimeMs: attr.atimeMs,
            mtimeMs: attr.mtimeMs,
        });
    }
    async copyTreeToUpper(src, dst) {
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
            this.assertQuota(data.byteLength);
            await this.recordBaseline(src);
            await this.recordBaseline(dst);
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
        const hadLowerDst = (await this.lowerAttr(dst)) !== undefined;
        if (hadLowerDst) {
            this.opaqueDirs.add(dst);
        }
        for (const t of [...this.tombstones]) {
            if (isDescendantOrEqual(t, dst)) {
                this.tombstones.delete(t);
            }
        }
        this.upper.mkdir(dst, attr.mode ?? 0o755);
        const entries = await this.readdir(src);
        for (const entry of entries) {
            await this.copyTreeToUpper(joinGuestPath(src, entry.name), joinGuestPath(dst, entry.name));
        }
    }
    wrapUpperFile(file, guestPath, allowWrite) {
        return {
            read: (offset, length) => file.read(offset, length),
            write: allowWrite && file.write
                ? async (offset, data) => {
                    const curSize = (await file.getattr?.())?.size ?? 0;
                    const growth = Math.max(0, offset + data.byteLength - curSize);
                    this.assertQuota(growth);
                    const written = await file.write(offset, data);
                    this.emit("write", guestPath);
                    return written;
                }
                : undefined,
            getattr: file.getattr
                ? async () => stripIno(await file.getattr())
                : undefined,
            setattr: file.setattr
                ? async (attr) => {
                    if (attr.size !== undefined) {
                        if (!allowWrite)
                            throw new FsError("EBADF", guestPath);
                        const curSize = (await file.getattr?.())?.size ?? 0;
                        this.assertQuota(Math.max(0, attr.size - curSize));
                    }
                    await file.setattr(attr);
                    this.emit(attr.size !== undefined ? "truncate" : "setattr", guestPath);
                }
                : undefined,
            fsync: file.fsync ? () => file.fsync() : undefined,
            close: file.close ? () => file.close() : undefined,
        };
    }
    wrapLowerReadOnlyFile(file, guestPath) {
        return {
            read: (offset, length) => file.read(offset, length),
            write: undefined,
            getattr: file.getattr
                ? async () => stripIno(await file.getattr())
                : undefined,
            // Allow fchmod/futimens on an open read-only fd by copying up on demand
            setattr: async (attr) => {
                if (attr.size !== undefined) {
                    throw new FsError("EBADF", guestPath);
                }
                await this.setattr(guestPath, attr);
            },
            fsync: file.fsync ? () => file.fsync() : undefined,
            close: file.close ? () => file.close() : undefined,
        };
    }
    // ---- Instant Rollback & Commit Sync Controls ----
    /**
     * Instantly discard all in-memory changes (upper, tombstones, opaqueDirs),
     * restoring the guest view to match the host directory without rebooting.
     */
    reset() {
        this.upper = new MemoryFs();
        this.tombstones.clear();
        this.opaqueDirs.clear();
        this.baselineHashes.clear();
        this.emit("reset", "/");
    }
    /**
     * Hot-swap the underlying read-only host directory backing this OverlayFs
     * and clear all in-memory overlay state. Used by desktop apps when the user
     * switches workspaces without rebooting the Linux VM.
     */
    switchHostDir(newHostDir, customLower) {
        this.hostDir = path.resolve(newHostDir);
        this.lower = customLower ?? nodeFs(this.hostDir);
        this.upper = new MemoryFs();
        this.tombstones.clear();
        this.opaqueDirs.clear();
        this.baselineHashes.clear();
        this.emit("switch-workdir", "/");
    }
    /**
     * Discard in-memory changes for a single path (and its descendants if it is
     * a directory), restoring it to the current host disk state.
     */
    discardPath(relOrGuestPath) {
        const p = this.norm(relOrGuestPath);
        if (p === "/") {
            this.reset();
            return;
        }
        if (this.upper.exists(p)) {
            this.upper.rm(p, { recursive: true, force: true });
        }
        for (const t of [...this.tombstones]) {
            if (isDescendantOrEqual(t, p)) {
                this.tombstones.delete(t);
            }
        }
        for (const op of [...this.opaqueDirs]) {
            if (isDescendantOrEqual(op, p)) {
                this.opaqueDirs.delete(op);
            }
        }
        for (const key of [...this.baselineHashes.keys()]) {
            if (isDescendantOrEqual(key, p)) {
                this.baselineHashes.delete(key);
            }
        }
        this.pruneRedundantUpperDirs(parentGuestPath(p));
        this.emit("discard", p);
    }
    /**
     * Synchronize in-memory state after committing a subset (or all) of paths to
     * the host disk so those paths are no longer reported as dirty while any
     * uncommitted changes remain intact in memory.
     */
    markCommitted(relOrGuestPaths) {
        for (const raw of relOrGuestPaths) {
            const p = this.norm(raw);
            if (p === "/") {
                this.reset();
                return;
            }
            const stat = this.upper.stat(p);
            if (stat && stat.type !== "dir") {
                this.upper.rm(p, { force: true });
            }
            else if (stat && stat.type === "dir") {
                // Only remove empty dir from upper so uncommitted siblings stay intact
                if (this.upper.readdir(p).length === 0) {
                    this.upper.rm(p, { force: true });
                }
            }
            this.tombstones.delete(p);
            this.opaqueDirs.delete(p);
            this.baselineHashes.delete(p);
            this.pruneRedundantUpperDirs(parentGuestPath(p));
        }
        this.emit("commit", "/");
    }
    pruneRedundantUpperDirs(startDir) {
        let cur = startDir;
        while (cur !== "/") {
            const st = this.upper.stat(cur);
            if (!st || st.type !== "dir")
                break;
            if (this.upper.readdir(cur).length > 0)
                break;
            if (this.opaqueDirs.has(cur))
                break;
            this.upper.rm(cur, { force: true });
            cur = parentGuestPath(cur);
        }
    }
    /**
     * Detect files that changed externally on the host disk since the sandbox
     * first touched them.
     */
    async detectHostConflicts(changes) {
        const list = changes ?? (await this.collectChanges());
        const conflicts = [];
        for (const change of list) {
            if (change.entryKind !== "file")
                continue;
            const baseline = this.baselineHashes.get(change.guestPath);
            if (baseline === undefined)
                continue;
            const curAttr = await this.lowerAttr(change.guestPath);
            if (baseline === null) {
                // Path did not exist on host when sandbox created it
                if (curAttr) {
                    conflicts.push({
                        path: change.path,
                        reason: "File was created externally on host during this session",
                    });
                }
            }
            else {
                if (!curAttr) {
                    conflicts.push({
                        path: change.path,
                        reason: "File was deleted externally on host during this session",
                    });
                }
                else if (curAttr.type !== "file") {
                    conflicts.push({
                        path: change.path,
                        reason: `File type changed externally on host (now ${curAttr.type})`,
                    });
                }
                else {
                    const curBytes = await this.readLowerFileBytes(change.guestPath);
                    if (sha256Hex(curBytes) !== baseline) {
                        conflicts.push({
                            path: change.path,
                            reason: "File was modified externally on host during this session",
                        });
                    }
                }
            }
        }
        return conflicts;
    }
    // ---- Fs interface methods ----
    async getattr(path) {
        const p = this.norm(path);
        if (this.upper.exists(p)) {
            return stripIno(this.upper.getattr(p));
        }
        if (this.isHiddenInLower(p)) {
            throw new FsError("ENOENT", p);
        }
        return stripIno(await this.lower.getattr(p));
    }
    async readdir(path) {
        const p = this.norm(path);
        const attr = await this.getattr(p);
        if (attr.type !== "dir") {
            throw new FsError("ENOTDIR", p);
        }
        const merged = new Map();
        if (!this.isHiddenInLower(p) && !this.opaqueDirs.has(p)) {
            try {
                const lowerEntries = await this.lower.readdir(p);
                for (const entry of lowerEntries) {
                    const childPath = joinGuestPath(p, entry.name);
                    if (!this.tombstones.has(childPath)) {
                        merged.set(entry.name, { name: entry.name, type: entry.type });
                    }
                }
            }
            catch (err) {
                if (!isNotFoundError(err))
                    throw err;
            }
        }
        if (this.upper.exists(p)) {
            const upperEntries = this.upper.readdir(p);
            for (const entry of upperEntries) {
                merged.set(entry.name, { name: entry.name, type: entry.type });
            }
        }
        return [...merged.values()].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    }
    async readlink(path) {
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
    async open(path, flags) {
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
                    await this.recordBaseline(p);
                    await this.ensureParentInUpper(p);
                    this.upper.writeFile(p, new Uint8Array(0), {
                        mode: attr.mode ?? 0o644,
                    });
                    this.emit("truncate", p);
                }
                else {
                    await this.copyUpFile(p);
                }
            }
            else if (flags.truncate) {
                this.emit("truncate", p);
            }
            const file = this.upper.open(p, flags);
            return this.wrapUpperFile(file, p, true);
        }
        if (this.upper.exists(p)) {
            const file = this.upper.open(p, flags);
            return this.wrapUpperFile(file, p, false);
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
        return this.wrapLowerReadOnlyFile(file, p);
    }
    async create(path, mode) {
        const p = this.norm(path);
        const existing = await this.tryGetattr(p);
        if (existing) {
            throw new FsError("EEXIST", p);
        }
        await this.recordBaseline(p);
        await this.ensureParentInUpper(p);
        this.tombstones.delete(p);
        const file = this.upper.create(p, mode);
        this.emit("create", p);
        return this.wrapUpperFile(file, p, true);
    }
    async mkdir(path, mode) {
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
        this.emit("mkdir", p);
    }
    async symlink(path, target) {
        const p = this.norm(path);
        const existing = await this.tryGetattr(p);
        if (existing) {
            throw new FsError("EEXIST", p);
        }
        await this.ensureParentInUpper(p);
        this.tombstones.delete(p);
        this.upper.symlink(p, target);
        this.emit("symlink", p, target);
    }
    async remove(path, dir) {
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
        else if (attr.type === "file") {
            await this.recordBaseline(p);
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
        this.emit("remove", p);
    }
    async rename(from, to) {
        const src = this.norm(from);
        const dst = this.norm(to);
        if (src === "/" || dst === "/") {
            throw new FsError("EBUSY");
        }
        const srcAttr = await this.getattr(src);
        if (src === dst)
            return;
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
        this.emit("rename", src, dst);
    }
    async setattr(path, attr) {
        const p = this.norm(path);
        const cur = await this.getattr(p);
        if (!this.upper.exists(p)) {
            if (cur.type === "dir") {
                await this.ensureParentInUpper(p);
                this.upper.mkdir(p, cur.mode ?? 0o755);
            }
            else {
                await this.copyUpFile(p);
            }
        }
        if (attr.size !== undefined && cur.type === "file") {
            const curSize = this.upper.getattr(p).size ?? 0;
            this.assertQuota(Math.max(0, attr.size - curSize));
        }
        this.upper.setattr(p, attr);
        this.emit(attr.size !== undefined ? "truncate" : "setattr", p);
    }
    async statfs() {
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
    async collectChanges() {
        const changes = new Map();
        const replacedDirAncestors = new Set();
        const hasReplacedNonDirAncestor = (p) => {
            for (const anc of getAncestors(p)) {
                if (replacedDirAncestors.has(anc))
                    return true;
                const uAnc = this.upper.stat(anc);
                if (uAnc && uAnc.type !== "dir")
                    return true;
            }
            return false;
        };
        const recordDeletedTreeFromLower = async (p) => {
            if (this.upper.exists(p) || hasReplacedNonDirAncestor(p)) {
                return;
            }
            const lAttr = await this.lowerAttr(p);
            if (!lAttr)
                return;
            if (lAttr.type === "dir") {
                try {
                    const entries = await this.lower.readdir(p);
                    for (const entry of entries) {
                        await recordDeletedTreeFromLower(joinGuestPath(p, entry.name));
                    }
                }
                catch (err) {
                    if (!isNotFoundError(err))
                        throw err;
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
            }
            else if (lAttr.type === "file") {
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
            }
            else if (lAttr.type === "symlink") {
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
        const walkUpper = async (dirPath) => {
            const entries = this.upper.readdir(dirPath);
            for (const entry of entries) {
                const p = joinGuestPath(dirPath, entry.name);
                const uAttr = this.upper.getattr(p);
                const lAttr = await this.lowerAttr(p);
                if (!lAttr) {
                    if (uAttr.type === "file") {
                        changes.set(p, {
                            path: p.slice(1),
                            guestPath: p,
                            kind: "added",
                            entryKind: "file",
                            content: this.upper.readFile(p),
                            mode: uAttr.mode,
                        });
                    }
                    else if (uAttr.type === "symlink") {
                        changes.set(p, {
                            path: p.slice(1),
                            guestPath: p,
                            kind: "added",
                            entryKind: "symlink",
                            symlinkTarget: this.upper.readlink(p),
                            mode: uAttr.mode,
                        });
                    }
                    else if (uAttr.type === "dir") {
                        const subEntries = this.upper.readdir(p);
                        if (subEntries.length === 0) {
                            changes.set(p, {
                                path: p.slice(1),
                                guestPath: p,
                                kind: "added",
                                entryKind: "dir",
                                mode: uAttr.mode,
                            });
                        }
                        else {
                            await walkUpper(p);
                        }
                    }
                    continue;
                }
                if (lAttr.type !== uAttr.type) {
                    if (lAttr.type === "dir") {
                        replacedDirAncestors.add(p);
                    }
                    const base = {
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
                    }
                    else if (uAttr.type === "symlink") {
                        base.symlinkTarget = this.upper.readlink(p);
                    }
                    if (lAttr.type === "file") {
                        base.originalContent = await this.readLowerFileBytes(p);
                    }
                    else if (lAttr.type === "symlink" && this.lower.readlink) {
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
                }
                else if (uAttr.type === "symlink") {
                    const newTarget = this.upper.readlink(p);
                    const oldTarget = this.lower.readlink
                        ? await this.lower.readlink(p)
                        : "";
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
                }
                else if (uAttr.type === "dir") {
                    const newMode = (uAttr.mode ?? 0o755) & 0o777;
                    const oldMode = (lAttr.mode ?? 0o755) & 0o777;
                    if (newMode !== oldMode) {
                        changes.set(p, {
                            path: p.slice(1),
                            guestPath: p,
                            kind: "modified",
                            entryKind: "dir",
                            mode: uAttr.mode,
                            originalMode: lAttr.mode,
                        });
                    }
                    await walkUpper(p);
                    if (this.opaqueDirs.has(p)) {
                        try {
                            const lowerChildren = await this.lower.readdir(p);
                            for (const child of lowerChildren) {
                                const childPath = joinGuestPath(p, child.name);
                                if (!this.upper.exists(childPath)) {
                                    await recordDeletedTreeFromLower(childPath);
                                }
                            }
                        }
                        catch (err) {
                            if (!isNotFoundError(err))
                                throw err;
                        }
                    }
                }
            }
        };
        await walkUpper("/");
        for (const tomb of this.tombstones) {
            if (this.upper.exists(tomb) || hasReplacedNonDirAncestor(tomb))
                continue;
            await recordDeletedTreeFromLower(tomb);
        }
        return [...changes.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    }
}
//# sourceMappingURL=overlay-fs.js.map