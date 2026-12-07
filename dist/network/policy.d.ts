import { type NetworkConfig, type ServiceDef } from "./config.js";
/** Managed per-service virtual addresses live here (never routed on the host). */
export declare const SERVICE_SUBNET = "10.89.0.0/24";
/** Gateway address the guest uses for host loopback services. */
export declare const HOST_GATEWAY_IP = "10.0.2.2";
export declare const INTERNAL_SUFFIX = "sshell.internal";
export declare const HOST_ALIASES: Set<string>;
/** How long a DNS-selector approval stays valid for new connections. */
export declare const DNS_APPROVAL_TTL_MS: number;
export type Destination = {
    kind: "peer";
    service: string;
} | {
    kind: "host";
} | {
    kind: "external";
    ip: string;
} | {
    kind: "invalid";
    detail: string;
};
export interface Decision {
    allowed: boolean;
    reason: string;
}
export declare function isPublicIPv4(ip: string): boolean;
/**
 * Compiled, immutable policy for one network manifest. Every decision is
 * keyed by the manager-assigned source service identity (never a guest
 * supplied address). Peer connections require ALL of: a shared network that
 * allows the connection, the source VM's egress allowlist, and the
 * destination VM's ingress allowlist.
 */
export declare class NetworkPolicy {
    readonly config: NetworkConfig;
    private readonly addrByService;
    private readonly serviceByAddr;
    private readonly dnsApprovals;
    constructor(config: NetworkConfig);
    get serviceNames(): string[];
    service(name: string): ServiceDef;
    addressOf(service: string): string;
    sharedNetworks(a: string, b: string): string[];
    /** Names `src` can resolve for `dst` (only when they share a network). */
    namesFor(dst: string): string[];
    /**
     * Resolve a guest DNS question against the managed namespace.
     * Returns addresses, `null` for an internal name that does not exist for
     * this source (NXDOMAIN), or `undefined` when the name is external.
     */
    resolveInternal(src: string, rawName: string): string[] | null | undefined;
    /** Classify an address the guest's network stack handed to the backend. */
    classify(host: string): Destination;
    private hostReachable;
    /** Decide a new TCP connection from `src` to `dest:port`. */
    decide(src: string, dest: Destination, port: number): Decision;
    private decidePeer;
    private decideExternal;
    private externalRuleMatches;
    /** Whether `src` may send an external DNS question for `name` at all. */
    decideLookup(src: string, rawName: string): Decision;
    /**
     * Filter resolved addresses by the source's ceiling and, for DNS selectors,
     * remember which addresses the name approved (bounded by a TTL).
     */
    approveLookup(src: string, rawName: string, ips: string[]): string[];
    /** Whether a host publication reaches `service:guestPort` (static check). */
    decidePublication(service: string, guestPort: number): Decision;
    /** Whether an exact DNS endpoint rule would allow `name:port` (offline check). */
    decideDnsEndpoint(src: string, name: string, port: number): Decision;
    /** Human-readable summary of the compiled topology and policies. */
    describe(): string;
}
