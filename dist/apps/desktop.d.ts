import { SandboxSession } from "../backend/session.js";
import type { DistroName, NetworkMode } from "../backend/types.js";
import { type ControlServer } from "../control/server.js";
export interface DesktopAppDefinition {
    id: string;
    title: string;
    defaultPort: number;
    handler: string;
    html: string;
}
export interface DesktopAppOptions {
    workdir: string;
    distro: DistroName;
    netMode?: NetworkMode;
    enableNet?: boolean;
    /** Number of virtual CPU cores (1..16, default 1) */
    cpus?: number;
    /** Fixed guest RAM in MiB (64..4096, default 2048) */
    memoryMiB?: number;
    /** Host localhost port (defaults to the app's preferred port; pass 0 for ephemeral) */
    port?: number;
    /** Skip automatically launching the native window / browser */
    noOpen?: boolean;
    /** Open in the default browser instead of a native app window (useful for Safari "Add to Dock" PWA) */
    preferBrowser?: boolean;
    /** Register running session in ~/.sshell/session.json for `sshell mcp --attach` */
    registerSession?: boolean;
    /** Optional custom directory for session.json (primarily for tests) */
    sessionDir?: string;
}
export interface RunningDesktopApp {
    readonly session: SandboxSession;
    readonly server: ControlServer;
    readonly guestPort: number;
    stop(): Promise<void>;
}
/**
 * Shared runtime for sandboxed desktop demos:
 * 1. Boots an isolated Linux VM (`unkernel`) with OverlayFs at `/work` and the
 *    read-only app + PWA bundle at `/app`.
 * 2. Starts BusyBox `nc -lk -s 127.0.0.1 -p 8080 -e /app/handler.sh` inside the
 *    guest VM so every file operation executes inside Linux over CoW.
 * 3. Exposes the guest app + authenticated Host Control API (`/__sshell/*`) on
 *    `127.0.0.1:<port>` over `vsock` (works completely offline).
 */
export declare function startDesktopApp(definition: DesktopAppDefinition, options: DesktopAppOptions, onShutdownRequested?: () => void): Promise<RunningDesktopApp>;
/**
 * Run a demo app interactively from the CLI, opening a native desktop
 * window on macOS/Windows/Linux and keeping the VM running until closed or Quit.
 */
export declare function runDesktopAppCli(definition: DesktopAppDefinition, options: DesktopAppOptions): Promise<number>;
