import type { KernelInstance } from "unkernel";
export interface ForwardSpec {
    hostPort: number;
    guestPort: number;
}
export interface PortForward {
    readonly hostPort: number;
    readonly guestPort: number;
    close(): Promise<void>;
}
/**
 * Parse a port forwarding spec such as "3000:8080" (host:guest) or "8080"
 * (same port on host and guest). Host port 0 requests an OS-assigned port.
 */
export declare function parseForwardSpec(spec: string): ForwardSpec;
/**
 * Bind a local TCP server on 127.0.0.1:<hostPort> and proxy each connection
 * over unkernel's vsock transport to guest 127.0.0.1:<guestPort>.
 * Works even when host networking (--net) is completely disabled.
 */
export declare function forwardPort(vm: KernelInstance, hostPort: number, guestPort: number): Promise<PortForward>;
