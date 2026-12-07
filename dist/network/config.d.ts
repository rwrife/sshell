import type { DistroName } from "../backend/types.js";
/**
 * Service egress ceiling:
 * - "full":     anything reachable from the host (internet, LAN, host loopback) — the default
 * - "internet": public internet addresses only (no host, LAN, link-local or metadata)
 * - "none":     no egress beyond peers and explicitly granted host services
 */
export type EgressMode = "full" | "internet" | "none";
export type IngressSelector = {
    service: string;
} | {
    host: true;
};
export type EgressSelector = {
    service: string;
} | {
    host: true;
} | {
    cidr: string;
} | {
    dns: string;
};
export interface IngressRule {
    from: IngressSelector;
    tcp: number[];
}
export interface EgressRule {
    to: EgressSelector;
    tcp: number[];
}
export interface AccessPolicy {
    /** When present, a complete allowlist for new inbound connections ([] denies all). */
    ingress?: IngressRule[];
    /** When present, a complete allowlist for new outbound connections ([] denies all). */
    egress?: EgressRule[];
}
export interface ConnectionRule {
    from: string;
    to: string;
    tcp: number[];
}
export interface NetworkDef {
    /** Omitted: every member may connect to every other member on any port. */
    connections?: ConnectionRule[];
}
export interface PublishSpec {
    hostPort: number;
    guestPort: number;
}
export interface ServiceDef {
    distro: DistroName;
    networks: string[];
    /** Shell command run inside the VM after boot (via /bin/sh -c). */
    command?: string;
    /** Optional host directory mounted Copy-on-Write at /work (changes are discarded). */
    mount?: string;
    cpus?: number;
    memory?: string | number;
    env: Record<string, string>;
    egress: EgressMode;
    /** Host loopback TCP ports this service may reach via host.sshell.internal / 10.0.2.2. */
    hostServices: number[];
    publish: PublishSpec[];
    access: AccessPolicy;
}
export interface NetworkConfig {
    version: 1;
    networks: Record<string, NetworkDef>;
    services: Record<string, ServiceDef>;
}
export declare class NetworkConfigError extends Error {
    constructor(message: string);
}
export declare function ipToInt(ip: string): number;
export declare function intToIp(n: number): string;
export interface Cidr {
    base: number;
    mask: number;
    text: string;
}
/** Parse an IPv4 CIDR such as "203.0.113.8/32" (a bare address means /32). */
export declare function parseCidr(raw: string): Cidr;
export declare function cidrContains(cidr: Cidr, ip: string): boolean;
/**
 * Parse and strictly validate a network manifest (`sshell.network.json`).
 * Unknown fields, dangling references, and ambiguous rules are rejected
 * before any VM boots.
 */
export declare function parseNetworkConfig(input: unknown): NetworkConfig;
