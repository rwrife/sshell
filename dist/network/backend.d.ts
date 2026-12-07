import { type KernelInstance, type NetBackend, type NetConnection, type NetConnectionEvents } from "unkernel";
import type { NetworkPolicy } from "./policy.js";
/** A decision the data plane made, for logging and `sshell network up` output. */
export interface FlowEvent {
    source: string;
    kind: "connect" | "lookup" | "udp";
    target: string;
    allowed: boolean;
    reason: string;
}
export interface ManagedBackendOptions {
    policy: NetworkPolicy;
    /** The manager-assigned identity of the VM this backend serves. */
    service: string;
    /** Running peer VMs, looked up at connect time. */
    peers: (name: string) => KernelInstance | undefined;
    /** Upstream for allowed host/external traffic. Default directBackend(). */
    upstream?: NetBackend;
    onFlow?: (event: FlowEvent) => void;
    /** Timeout for reaching a peer's listening port. Default 5000 ms. */
    peerConnectTimeoutMs?: number;
}
/**
 * Bridge a guest TCP flow to a TCP port on a peer VM's loopback over
 * vsock. Supports backpressure (pause/resume, buffered + onDrain),
 * half-close in both directions and abort.
 */
export declare function peerConnection(target: KernelInstance, port: number, ev: NetConnectionEvents, timeoutMs: number): NetConnection;
/**
 * The per-VM NetBackend behind `new NetStack({ backend, hostLoopback: true })`.
 * Every new flow is checked against the compiled policy, keyed by the
 * manager-assigned service identity. Allowed peer flows go over vsock to
 * the peer VM; allowed host/external flows go to the upstream backend.
 * Denied flows are refused (the guest sees ECONNREFUSED / NXDOMAIN).
 */
export declare function createManagedBackend(opts: ManagedBackendOptions): NetBackend;
