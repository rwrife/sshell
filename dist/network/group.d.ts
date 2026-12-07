import { type Subprocess } from "unkernel";
import { SandboxSession } from "../backend/session.js";
import type { PortForward } from "../backend/forward.js";
import { type FlowEvent } from "./backend.js";
import type { NetworkConfig } from "./config.js";
import { NetworkPolicy } from "./policy.js";
export interface NetworkGroupOptions {
    /** Base directory for relative `mount` paths. Default process.cwd(). */
    baseDir?: string;
    /** Receives lifecycle lines and command output (`[svc] ...`). */
    log?: (line: string) => void;
    /** Receives every allow/deny decision the data plane makes. */
    onFlow?: (event: FlowEvent) => void;
}
export interface RunningService {
    readonly name: string;
    readonly address: string;
    readonly session: SandboxSession;
    readonly process?: Subprocess;
    readonly forwards: PortForward[];
}
/**
 * A set of sandbox VMs wired together by a network manifest. Each VM gets
 * a private `NetStack` whose backend enforces the compiled policy; VM-to-VM
 * traffic is carried over vsock, so nothing is exposed on the host except
 * explicit `publish` entries (bound to 127.0.0.1).
 */
export declare class NetworkGroup {
    readonly policy: NetworkPolicy;
    private readonly services;
    private readonly vms;
    private stopped;
    private constructor();
    static start(config: NetworkConfig, options?: NetworkGroupOptions): Promise<NetworkGroup>;
    get(name: string): RunningService;
    list(): RunningService[];
    /** Stop every VM (idempotent). */
    stop(): Promise<void>;
}
