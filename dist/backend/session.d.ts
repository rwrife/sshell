import { type CommandsOption, type ExecOptions, type ExecResult, type FsSource, type HostCommand, type KernelInstance, type KernelSource, type MountOptions, type NetBackend, type NetDevice, type PipeOptions, type Pty, type PtyOptions, type Subprocess } from "unkernel";
import type { OverlayFs } from "../fs/overlay-fs.js";
import { type PortForward } from "./forward.js";
import type { DistroName, NetworkMode } from "./types.js";
export declare const DEFAULT_VM_CPUS = 1;
export declare const MAX_VM_CPUS = 16;
export declare const DEFAULT_VM_MEMORY_MIB = 2048;
export declare const MIN_VM_MEMORY_MIB = 64;
export declare const MAX_VM_MEMORY_MIB = 4096;
/**
 * Parse and validate a guest virtual CPU count (`1`..`MAX_VM_CPUS`).
 */
export declare function parseCpuCount(raw: string | number): number;
/**
 * Parse and validate a guest RAM specification into MiB (`MIN_VM_MEMORY_MIB`..`MAX_VM_MEMORY_MIB`).
 * Accepts bare MiB numbers (e.g. `512`, `2048`) or unit-suffixed strings (`512m`, `2g`, `1.5gb`, `2048MiB`).
 */
export declare function parseMemoryMiB(raw: string | number): number;
export interface ExtraMount {
    guestPath: string;
    fs: FsSource;
    options?: MountOptions;
}
export interface SandboxSessionOptions {
    distro: DistroName;
    /** Network isolation mode: "none" (default), "local" (host loopback only), or "full" (internet). */
    netMode?: NetworkMode;
    /** Legacy boolean alias: true -> "full", false -> "none". */
    enableNet?: boolean;
    /**
     * Custom guest network device (e.g. a managed private-network `NetStack`).
     * When set it replaces the device derived from `netMode`.
     */
    netDevice?: NetDevice | NetBackend;
    /** Number of virtual CPU cores (1..16, default 1). Values > 1 boot the SMP kernel via worker_threads. */
    cpus?: number;
    /** Fixed guest RAM in MiB (64..4096, default 2048). */
    memoryMiB?: number;
    /** Optional Copy-on-Write OverlayFs mounted at `mountPoint` (omit for full isolation / --no-mount). */
    fs?: OverlayFs;
    /** Guest path where `fs` is mounted when provided (defaults to "/work"). */
    mountPoint?: string;
    extraMounts?: ExtraMount[];
    commands?: CommandsOption;
    /** Optional sparse ext4 kwdata disk image (used for cached preset layers). */
    dataDiskPath?: string;
    /**
     * When true (default), attaches `dataDiskPath` read-only under an ephemeral
     * in-memory CowDisk overlay (`snapshot: true`) so multiple sessions can share
     * the same cached layer concurrently. Set false only when building a layer.
     */
    dataDiskSnapshot?: boolean;
}
export declare function resolveNetworkMode(options: {
    netMode?: NetworkMode;
    enableNet?: boolean;
}): NetworkMode;
/**
 * Construct the unkernel network device matching `mode`:
 * - "none":  undefined (guest has no eth0)
 * - "local": NetStack with hostLoopback=true + policyBackend allowing ONLY 127.0.0.1
 *            and resolving host.sshell.local / host.docker.internal -> 10.0.2.2
 *            while blocking all external IPs and external DNS queries
 * - "full":  directBackend() (full internet access via host sockets)
 */
export declare function createNetDevice(mode: NetworkMode): NetDevice | NetBackend | undefined;
export declare function resolveKernelSource(): KernelSource | undefined;
/**
 * Extract the bundled sparse ext4 (`kwdata`) template from `unkernel.wasm`.
 * Cached in-process so repeated layer builds do not re-parse the WASM module.
 */
export declare function getBundledDataDiskTemplate(): Promise<Uint8Array>;
/**
 * Long-lived warm unkernel VM session with Copy-on-Write OverlayFs, concurrent
 * exec/PTY support, zero-network vsock TCP port forwarding, and host commands.
 */
export declare class SandboxSession {
    readonly vm: KernelInstance;
    readonly fs: OverlayFs | undefined;
    readonly mountPoint: string | undefined;
    readonly distro: DistroName;
    readonly netMode: NetworkMode;
    readonly enableNet: boolean;
    readonly cpus: number;
    readonly memoryMiB: number;
    private readonly mounts;
    private readonly forwards;
    private readonly ownedDisks;
    private stopped;
    private constructor();
    static start(options: SandboxSessionOptions): Promise<SandboxSession>;
    exec(file: string, args?: readonly string[], opts?: ExecOptions): Promise<ExecResult<string>>;
    spawnPty(file?: string, args?: readonly string[], opts?: PtyOptions): Promise<Pty>;
    spawnPipes(file: string, args?: readonly string[], opts?: Omit<PipeOptions, "pty">): Promise<Subprocess>;
    /**
     * Send an HTTP/1.1 request directly to a server listening on the guest's
     * loopback (`127.0.0.1:<guestPort>`) over vsock (works offline).
     */
    fetchGuest(guestPort: number, urlPath: string, init?: RequestInit): Promise<Response>;
    /** Forward host `127.0.0.1:<hostPort>` to guest `127.0.0.1:<guestPort>` over vsock. */
    forward(hostPort: number, guestPort: number): Promise<PortForward>;
    /** Register an opt-in host bridge command at `/run/kw/bin/<name>` inside the guest. */
    addCommand(name: string, handler: HostCommand): Promise<void>;
    /** Flush all guest filesystems and block devices (ksys_sync). */
    sync(): Promise<void>;
    /**
     * Drop Linux guest VFS dentry/inode/page caches so host-side OverlayFs
     * rollbacks (`reset` / `discardPath`) are immediately visible in the guest
     * without waiting for 9p's 1-second `metatimeout` window.
     */
    dropGuestFsCache(): Promise<void>;
    /**
     * Hot-swap the mounted OverlayFs to a different host directory without
     * rebooting the guest VM, dropping Linux VFS caches so new files appear
     * immediately.
     */
    switchWorkdir(newHostDir: string): Promise<string>;
    /**
     * Poll a guest TCP port over vsock until a guest service begins accepting
     * connections, or reject after `timeoutMs`.
     */
    waitForPort(guestPort: number, timeoutMs?: number): Promise<void>;
    getActiveForwards(): Array<{
        hostPort: number;
        guestPort: number;
    }>;
    stop(): Promise<void>;
}
