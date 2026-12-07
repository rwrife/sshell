import { SandboxSession } from "../../backend/session.js";
import type { DistroName, NetworkMode } from "../../backend/types.js";
import { type ControlServer } from "../../control/server.js";
export declare const NOTES_GUEST_PORT = 8080;
export declare const DEFAULT_NOTES_HOST_PORT = 4321;
/**
 * Default notes workspace used when launched as a standalone desktop app
 * (`--desktop`) without an explicit `--workdir`. Auto-creates the folder and
 * seeds `Welcome.md` if empty.
 */
export declare function ensureDefaultNotesDir(): Promise<string>;
export interface NotesAppOptions {
    workdir: string;
    distro: DistroName;
    netMode?: NetworkMode;
    enableNet?: boolean;
    /** Number of virtual CPU cores (1..16, default 1) */
    cpus?: number;
    /** Fixed guest RAM in MiB (64..4096, default 2048) */
    memoryMiB?: number;
    /** Host localhost port (defaults to 4321 with automatic fallback if busy; pass 0 for ephemeral) */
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
export interface RunningNotesApp {
    readonly session: SandboxSession;
    readonly server: ControlServer;
    readonly guestPort: number;
    stop(): Promise<void>;
}
/**
 * Start the sandboxed Note Taker app:
 * 1. Boots an isolated Linux VM (`unkernel`) with OverlayFs at `/work` and the
 *    read-only Note Taker + PWA bundle at `/app`.
 * 2. Starts BusyBox `nc -lk -s 127.0.0.1 -p 8080 -e /app/handler.sh` inside the
 *    guest VM so every note operation executes inside Linux over CoW.
 * 3. Exposes the guest app + authenticated Host Control API (`/__sshell/*`) on
 *    `127.0.0.1:<port>` over `vsock` (works completely offline).
 */
export declare function startNotesApp(options: NotesAppOptions, onShutdownRequested?: () => void): Promise<RunningNotesApp>;
/**
 * Run the Note Taker app interactively from the CLI, opening a native desktop
 * window on macOS/Windows/Linux and keeping the VM running until closed or Quit.
 */
export declare function runNotesAppCli(options: NotesAppOptions): Promise<number>;
