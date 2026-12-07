import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sea from "node:sea";
import { fileURLToPath } from "node:url";
import { bundledBoot, bundledKernelUrl, createKernel, defaultCacheDir, directBackend, fetchDistro, loadKernelModule, MAX_CPUS, NetStack, openDisk, policyBackend, RELEASE_REPO, } from "unkernel";
import unkernelPkg from "unkernel/package.json" with { type: "json" };
import { GUEST_WORK_DIR } from "../utils/paths.js";
import { forwardPort } from "./forward.js";
export const DEFAULT_VM_CPUS = 1;
export const MAX_VM_CPUS = MAX_CPUS;
export const DEFAULT_VM_MEMORY_MIB = 2048;
export const MIN_VM_MEMORY_MIB = 64;
export const MAX_VM_MEMORY_MIB = 4096;
/**
 * Parse and validate a guest virtual CPU count (`1`..`MAX_VM_CPUS`).
 */
export function parseCpuCount(raw) {
    const str = typeof raw === "number" ? String(raw) : raw.trim();
    if (!/^\d+$/.test(str)) {
        throw new Error(`Invalid CPU count ${JSON.stringify(raw)}. Expected an integer from 1 to ${MAX_VM_CPUS}.`);
    }
    const n = Number(str);
    if (!Number.isInteger(n) || n < 1 || n > MAX_VM_CPUS) {
        throw new Error(`Invalid CPU count ${n}. Expected an integer from 1 to ${MAX_VM_CPUS}.`);
    }
    return n;
}
/**
 * Parse and validate a guest RAM specification into MiB (`MIN_VM_MEMORY_MIB`..`MAX_VM_MEMORY_MIB`).
 * Accepts bare MiB numbers (e.g. `512`, `2048`) or unit-suffixed strings (`512m`, `2g`, `1.5gb`, `2048MiB`).
 */
export function parseMemoryMiB(raw) {
    let mib;
    if (typeof raw === "number") {
        mib = raw;
    }
    else {
        const trimmed = raw.trim().toLowerCase();
        const match = trimmed.match(/^(\d+(?:\.\d+)?)\s*(m|mb|mib|g|gb|gib)?$/);
        if (!match) {
            throw new Error(`Invalid memory size ${JSON.stringify(raw)}. Examples: 512, 512m, 2g, 3072m.`);
        }
        const value = Number(match[1]);
        const unit = match[2];
        if (!Number.isFinite(value) || value <= 0) {
            throw new Error(`Invalid memory size ${JSON.stringify(raw)}. Expected a positive number.`);
        }
        if (unit === "g" || unit === "gb" || unit === "gib") {
            mib = Math.round(value * 1024);
        }
        else {
            mib = Math.round(value);
        }
    }
    if (!Number.isFinite(mib) || !Number.isInteger(mib)) {
        throw new Error(`Invalid memory size ${JSON.stringify(raw)}. Expected MiB integer or unit-suffixed size (e.g. 512m, 2g).`);
    }
    if (mib < MIN_VM_MEMORY_MIB || mib > MAX_VM_MEMORY_MIB) {
        throw new Error(`Invalid memory size ${mib} MiB. Expected between ${MIN_VM_MEMORY_MIB} MiB and ${MAX_VM_MEMORY_MIB} MiB (4 GiB max for 32-bit Wasm kernel).`);
    }
    return mib;
}
export function resolveNetworkMode(options) {
    if (options.netMode)
        return options.netMode;
    return options.enableNet ? "full" : "none";
}
/**
 * Construct the unkernel network device matching `mode`:
 * - "none":  undefined (guest has no eth0)
 * - "local": NetStack with hostLoopback=true + policyBackend allowing ONLY 127.0.0.1
 *            and resolving host.sshell.local / host.docker.internal -> 10.0.2.2
 *            while blocking all external IPs and external DNS queries
 * - "full":  directBackend() (full internet access via host sockets)
 */
export function createNetDevice(mode) {
    if (mode === "none")
        return undefined;
    if (mode === "full")
        return directBackend();
    // mode === "local": host machine loopback only, zero internet/LAN access
    const inner = directBackend();
    const gated = policyBackend(inner, ({ host }) => host === "127.0.0.1", {
        sniff: {},
    });
    const localBackend = {
        connect: (addr, ev) => gated.connect(addr, ev),
        ...(gated.udp ? { udp: (addr, ev) => gated.udp(addr, ev) } : {}),
        async lookup(name) {
            const normalized = name.toLowerCase().replace(/\.$/, "");
            if (normalized === "host.sshell.local" ||
                normalized === "host.docker.internal" ||
                normalized === "host.local") {
                return ["10.0.2.2"];
            }
            const err = new Error(`External DNS blocked in --net=local mode: ${name}`);
            err.code = "ENOTFOUND";
            throw err;
        },
        close: () => gated.close(),
    };
    return new NetStack({
        backend: localBackend,
        hostLoopback: true,
    });
}
function isSeaRuntime() {
    try {
        return sea.isSea();
    }
    catch {
        return false;
    }
}
export function resolveKernelSource() {
    if (isSeaRuntime()) {
        return new Uint8Array(sea.getRawAsset("unkernel.wasm"));
    }
    try {
        const defaultPath = fileURLToPath(bundledKernelUrl);
        if (fs.existsSync(defaultPath)) {
            return undefined;
        }
    }
    catch {
        // Fall through to local node_modules resolution
    }
    const candidate = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../node_modules/unkernel/dist/unkernel.wasm");
    if (fs.existsSync(candidate)) {
        return candidate;
    }
    return undefined;
}
let cachedDataDiskTemplate;
/**
 * Extract the bundled sparse ext4 (`kwdata`) template from `unkernel.wasm`.
 * Cached in-process so repeated layer builds do not re-parse the WASM module.
 */
export function getBundledDataDiskTemplate() {
    if (!cachedDataDiskTemplate) {
        cachedDataDiskTemplate = (async () => {
            const source = resolveKernelSource() ?? bundledKernelUrl;
            const mod = await loadKernelModule(source);
            const boot = bundledBoot(mod);
            if (!boot.datadisk) {
                throw new Error("Bundled unkernel.wasm does not contain a kwdata disk template.");
            }
            return boot.datadisk;
        })().catch((err) => {
            cachedDataDiskTemplate = undefined;
            throw err;
        });
    }
    return cachedDataDiskTemplate;
}
function isRunningFromUnkernelPackage() {
    if (isSeaRuntime())
        return false;
    try {
        const pkgPath = fileURLToPath(new URL("../package.json", bundledKernelUrl));
        if (!fs.existsSync(pkgPath))
            return false;
        const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
        return parsed.name === "unkernel";
    }
    catch {
        return false;
    }
}
function findCachedDistroImage(distro) {
    try {
        const cacheRoot = defaultCacheDir();
        const versionDir = path.join(cacheRoot, `v${unkernelPkg.version}`);
        for (const ext of ["erofs", "ext4"]) {
            const candidate = path.join(versionDir, `${distro}.${ext}`);
            if (fs.existsSync(candidate)) {
                return candidate;
            }
        }
    }
    catch {
        // Ignore cache directory lookup errors
    }
    return undefined;
}
function createDistroProgressHandler() {
    let announcedDownload = false;
    let printedDownload = false;
    let lastPct = -1;
    const onProgress = (p) => {
        if (p.stage === "download" && !announcedDownload) {
            announcedDownload = true;
            process.stderr.write(`sshell: downloading ${p.name} Linux image automatically for first use; future launches reuse the cache.\n`);
        }
        if (p.stage === "download" && p.loaded !== undefined) {
            printedDownload = true;
            if (p.total && p.total > 0) {
                const pct = Math.min(100, Math.floor((p.loaded / p.total) * 100));
                if (pct !== lastPct) {
                    lastPct = pct;
                    const mbLoaded = (p.loaded / (1024 * 1024)).toFixed(1);
                    const mbTotal = (p.total / (1024 * 1024)).toFixed(1);
                    process.stderr.write(`\rDownloading ${p.name} image... ${pct}% (${mbLoaded}/${mbTotal} MiB)`);
                }
            }
        }
        else if (p.stage === "done" && printedDownload) {
            process.stderr.write("\r\x1b[2K");
            printedDownload = false;
        }
    };
    const finish = () => {
        if (printedDownload) {
            process.stderr.write("\n");
            printedDownload = false;
        }
    };
    return { onProgress, finish };
}
/**
 * Long-lived warm unkernel VM session with Copy-on-Write OverlayFs, concurrent
 * exec/PTY support, zero-network vsock TCP port forwarding, and host commands.
 */
export class SandboxSession {
    vm;
    fs;
    mountPoint;
    distro;
    netMode;
    enableNet;
    cpus;
    memoryMiB;
    mounts = [];
    forwards = [];
    ownedDisks = [];
    stopped = false;
    constructor(vm, overlay, mountPoint, distro, netMode, cpus, memoryMiB, ownedDisks) {
        this.vm = vm;
        this.fs = overlay;
        this.mountPoint = mountPoint;
        this.distro = distro;
        this.netMode = netMode;
        this.enableNet = netMode !== "none";
        this.cpus = cpus;
        this.memoryMiB = memoryMiB;
        this.ownedDisks = ownedDisks;
    }
    static async start(options) {
        const requestedCpus = options.cpus !== undefined
            ? parseCpuCount(options.cpus)
            : DEFAULT_VM_CPUS;
        const requestedMemoryMiB = options.memoryMiB !== undefined
            ? parseMemoryMiB(options.memoryMiB)
            : DEFAULT_VM_MEMORY_MIB;
        const hostThreads = os.availableParallelism();
        if (requestedCpus > hostThreads) {
            process.stderr.write(`sshell: warning: ${requestedCpus} CPUs requested on ${hostThreads} host CPU thread${hostThreads === 1 ? "" : "s"}; extra virtual CPUs may slow down inter-CPU waits.\n`);
        }
        const progress = createDistroProgressHandler();
        const fetchOpts = {
            onProgress: progress.onProgress,
        };
        const standalone = !isRunningFromUnkernelPackage();
        let distroPath;
        if (standalone && !process.env.UNKERNEL_RELEASE_URL) {
            distroPath = findCachedDistroImage(options.distro);
        }
        if (!distroPath) {
            if (standalone && !process.env.UNKERNEL_RELEASE_URL) {
                fetchOpts.releaseUrl = `https://github.com/${RELEASE_REPO}/releases/download/v${unkernelPkg.version}/`;
                fetchOpts.local = false;
            }
            try {
                distroPath = await fetchDistro(options.distro, fetchOpts);
            }
            catch (err) {
                // On Windows, concurrent processes downloading the same distro image on
                // a cold cache can race on renameSync() when another process already
                // moved and opened the target image (EPERM / EBUSY / EACCES).
                const code = err?.code;
                const cached = code === "EPERM" || code === "EBUSY" || code === "EACCES"
                    ? findCachedDistroImage(options.distro)
                    : undefined;
                if (cached) {
                    distroPath = cached;
                }
                else {
                    throw err;
                }
            }
            finally {
                progress.finish();
            }
        }
        const netMode = resolveNetworkMode(options);
        const netDevice = options.netDevice ?? createNetDevice(netMode);
        const kernelSource = resolveKernelSource();
        const ownedDisks = [];
        if (options.dataDiskPath) {
            const disk = await openDisk(options.dataDiskPath, {
                snapshot: options.dataDiskSnapshot ?? true,
            });
            ownedDisks.push(disk);
        }
        let vm;
        try {
            vm = await createKernel({
                ...(kernelSource ? { kernel: kernelSource } : {}),
                distro: distroPath,
                ...(options.cpus !== undefined ? { cpus: requestedCpus } : {}),
                ...(options.memoryMiB !== undefined
                    ? { memoryMiB: requestedMemoryMiB }
                    : {}),
                ...(ownedDisks.length > 0 ? { disks: ownedDisks } : {}),
                ...(netDevice ? { net: netDevice } : {}),
                ...(options.commands ? { commands: options.commands } : {}),
            });
        }
        catch (err) {
            for (const disk of ownedDisks) {
                try {
                    disk.close?.();
                }
                catch {
                    // Ignore close errors during boot failure cleanup
                }
            }
            throw err;
        }
        const actualCpus = vm.stats().cpus ?? requestedCpus;
        const mountPoint = options.fs
            ? (options.mountPoint ?? GUEST_WORK_DIR)
            : undefined;
        const session = new SandboxSession(vm, options.fs, mountPoint, options.distro, netMode, actualCpus, requestedMemoryMiB, ownedDisks);
        try {
            if (options.fs && mountPoint) {
                const workMount = await vm.mount(mountPoint, options.fs);
                session.mounts.push(workMount);
            }
            if (options.extraMounts) {
                for (const extra of options.extraMounts) {
                    const m = await vm.mount(extra.guestPath, extra.fs, extra.options);
                    session.mounts.push(m);
                }
            }
            return session;
        }
        catch (err) {
            await session.stop();
            throw err;
        }
    }
    async exec(file, args = [], opts = {}) {
        const cwd = opts.cwd ?? this.mountPoint;
        return await this.vm.exec(file, args, {
            ...opts,
            ...(cwd ? { cwd } : {}),
            encoding: "utf8",
        });
    }
    async spawnPty(file, args, opts = {}) {
        const cwd = opts.cwd ?? this.mountPoint;
        return await this.vm.spawn(file, args, {
            ...opts,
            pty: true,
            ...(cwd ? { cwd } : {}),
        });
    }
    async spawnPipes(file, args = [], opts = {}) {
        const cwd = opts.cwd ?? this.mountPoint;
        return await this.vm.spawn(file, args, {
            ...opts,
            pty: false,
            ...(cwd ? { cwd } : {}),
        });
    }
    /**
     * Send an HTTP/1.1 request directly to a server listening on the guest's
     * loopback (`127.0.0.1:<guestPort>`) over vsock (works offline).
     */
    async fetchGuest(guestPort, urlPath, init) {
        const normalizedPath = urlPath.startsWith("/") ? urlPath : `/${urlPath}`;
        return await this.vm.fetch(`http://127.0.0.1:${guestPort}${normalizedPath}`, init);
    }
    /** Forward host `127.0.0.1:<hostPort>` to guest `127.0.0.1:<guestPort>` over vsock. */
    async forward(hostPort, guestPort) {
        const fwd = await forwardPort(this.vm, hostPort, guestPort);
        this.forwards.push(fwd);
        return fwd;
    }
    /** Register an opt-in host bridge command at `/run/kw/bin/<name>` inside the guest. */
    async addCommand(name, handler) {
        await this.vm.addCommand(name, handler);
    }
    /** Flush all guest filesystems and block devices (ksys_sync). */
    async sync() {
        await this.vm.sync();
    }
    /**
     * Drop Linux guest VFS dentry/inode/page caches so host-side OverlayFs
     * rollbacks (`reset` / `discardPath`) are immediately visible in the guest
     * without waiting for 9p's 1-second `metatimeout` window.
     */
    async dropGuestFsCache() {
        await this.vm
            .exec("/bin/sh", ["-c", "echo 3 > /proc/sys/vm/drop_caches"], {
            user: "root",
            timeout: 2000,
        })
            .catch(() => { });
    }
    /**
     * Hot-swap the mounted OverlayFs to a different host directory without
     * rebooting the guest VM, dropping Linux VFS caches so new files appear
     * immediately.
     */
    async switchWorkdir(newHostDir) {
        if (!this.fs) {
            throw new Error("Cannot switch workdir when running in --no-mount mode");
        }
        const resolved = path.resolve(newHostDir);
        const stat = await fsp.stat(resolved);
        if (!stat.isDirectory()) {
            throw new Error(`Not a directory: ${resolved}`);
        }
        this.fs.switchHostDir(resolved);
        await this.dropGuestFsCache();
        return resolved;
    }
    /**
     * Poll a guest TCP port over vsock until a guest service begins accepting
     * connections, or reject after `timeoutMs`.
     */
    async waitForPort(guestPort, timeoutMs = 10_000) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            if (this.stopped) {
                throw new Error("Sandbox session stopped while waiting for guest port");
            }
            try {
                const sock = await this.vm.connect(guestPort, { timeout: 500 });
                sock.close();
                return;
            }
            catch {
                await new Promise((r) => setTimeout(r, 80));
            }
        }
        throw new Error(`Timed out after ${timeoutMs}ms waiting for guest service on port ${guestPort}`);
    }
    getActiveForwards() {
        return this.forwards.map((f) => ({
            hostPort: f.hostPort,
            guestPort: f.guestPort,
        }));
    }
    async stop() {
        if (this.stopped)
            return;
        this.stopped = true;
        await Promise.all(this.forwards.map((f) => f.close().catch(() => { })));
        this.forwards.length = 0;
        for (const m of [...this.mounts].reverse()) {
            if (m.mounted) {
                await m.unmount({ timeout: 2000 }).catch(() => { });
            }
        }
        this.mounts.length = 0;
        this.vm.stop({ code: 0, reason: "sshell session ended" });
        await this.vm.exited.catch(() => { });
        for (const disk of this.ownedDisks) {
            try {
                disk.close?.();
            }
            catch {
                // Ignore disk close errors during shutdown
            }
        }
        this.ownedDisks.length = 0;
    }
}
//# sourceMappingURL=session.js.map