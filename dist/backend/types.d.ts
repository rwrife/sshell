import type { OverlayFs } from "../fs/overlay-fs.js";
import type { LaunchPreset } from "../presets/index.js";
import type { ForwardSpec } from "./forward.js";
export type DistroName = "alpine" | "debian";
/**
 * Guest networking isolation mode:
 * - "none"  : No network interface at all (offline default)
 * - "local" : Host loopback ONLY via gateway 10.0.2.2 / host.sshell.local (internet & external DNS blocked)
 * - "full"  : Full internet access through host sockets
 */
export type NetworkMode = "none" | "local" | "full";
export interface SandboxOptions {
    distro: DistroName;
    /** Network isolation mode (defaults to "none"; overrides legacy `enableNet`). */
    netMode?: NetworkMode;
    /** Legacy boolean alias: true -> "full", false -> "none". */
    enableNet?: boolean;
    /** Number of virtual CPU cores (1..16, default 1). */
    cpus?: number;
    /** Fixed guest RAM in MiB (64..4096, default 2048). */
    memoryMiB?: number;
    /** Copy-on-Write OverlayFs mounted at /work. Omit for full filesystem isolation (--no-mount). */
    fs?: OverlayFs;
    command?: string[];
    forwards?: ForwardSpec[];
    /** Premade launch presets to auto-install inside the guest before launching the shell/command */
    presets?: LaunchPreset[];
    /** Explicit environment variables forwarded into the guest session */
    env?: Record<string, string>;
    /** Enable Docker-style distro-aware preset layer caching (defaults to true). */
    useCache?: boolean;
    /** Force rebuilding cached preset layers from scratch. */
    rebuildCache?: boolean;
    /** Override the host directory where cached preset layers are stored. */
    cacheDir?: string;
}
export interface SandboxBackend {
    /** Boot the sandbox, run the shell/command, and return the guest exit code. */
    run(options: SandboxOptions): Promise<number>;
}
