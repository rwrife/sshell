import type { Duplex } from "node:stream";
import type { SandboxSession } from "../backend/session.js";
export interface ControlServerOptions {
    session: SandboxSession;
    /** Host port to bind on 127.0.0.1 (0 = ephemeral OS-assigned port) */
    port?: number;
    /** Optional guest HTTP port to proxy non-control routes to over vsock */
    guestPort?: number;
    /** Optional app label stored in ~/.vesyx/session.json */
    appName?: string;
    /** Register this live server in ~/.vesyx/session.json so `vesyx mcp` can attach */
    registerSession?: boolean;
    /** Optional custom directory for session.json (primarily for tests) */
    sessionDir?: string;
    /** Optional callback triggered when POST /__vesyx/shutdown is invoked */
    onShutdownRequested?: () => void;
    /** Optional guard for managed VM shutdown; throw to leave the VM running. */
    beforeShutdown?: (discard: boolean) => Promise<void>;
    /** Runtime environment inherited by commands in a managed instance. */
    execEnv?: Record<string, string>;
    /** Persistent console owned by a managed VM supervisor. */
    console?: {
        connect(socket: Duplex, head: Buffer): void;
        output(): string;
    };
}
export interface ControlServer {
    readonly port: number;
    readonly token: string;
    /** Base URL on 127.0.0.1 without token */
    readonly url: string;
    /** Streamable HTTP MCP endpoint URL (`<url>/__vesyx/mcp`) */
    readonly mcpUrl: string;
    /** Authenticated launch URL for opening in a native app window / browser */
    readonly launchUrl: string;
    close(): Promise<void>;
}
/**
 * Start a localhost-only Host Control & App Proxy server.
 *
 * - Control endpoints under `/__vesyx/*` require the per-session secret token
 *   (via Bearer header, `X-Vesyx-Token`, query `?token=`, or SameSite=Strict cookie).
 * - When `guestPort` is set, all other routes are proxied straight into the
 *   isolated Linux guest over `vsock` (`vm.fetch`) with zero host network required.
 */
export declare function startControlServer(options: ControlServerOptions): Promise<ControlServer>;
