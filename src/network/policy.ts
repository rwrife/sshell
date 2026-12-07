import net from "node:net";
import {
  cidrContains,
  intToIp,
  ipToInt,
  parseCidr,
  type EgressRule,
  type NetworkConfig,
  type ServiceDef,
} from "./config.js";

/** Managed per-service virtual addresses live here (never routed on the host). */
export const SERVICE_SUBNET = "10.89.0.0/24";
const SERVICE_BASE = ipToInt("10.89.0.0");
const SERVICE_OFFSET = 10;
const SERVICE_CIDR = parseCidr(SERVICE_SUBNET);

/** Gateway address the guest uses for host loopback services. */
export const HOST_GATEWAY_IP = "10.0.2.2";
export const INTERNAL_SUFFIX = "sshell.internal";
export const HOST_ALIASES = new Set([
  `host.${INTERNAL_SUFFIX}`,
  "host.sshell.local",
  "host.docker.internal",
]);

/** How long a DNS-selector approval stays valid for new connections. */
export const DNS_APPROVAL_TTL_MS = 5 * 60_000;

export type Destination =
  | { kind: "peer"; service: string }
  | { kind: "host" }
  | { kind: "external"; ip: string }
  | { kind: "invalid"; detail: string };

export interface Decision {
  allowed: boolean;
  reason: string;
}

const allow = (reason: string): Decision => ({ allowed: true, reason });
const deny = (reason: string): Decision => ({ allowed: false, reason });

/**
 * Special-use IPv4 ranges that are never "public internet" (RFC 6890 and
 * friends): loopback, RFC1918, CGNAT, link-local/cloud metadata, multicast,
 * documentation, benchmarking, reserved and broadcast.
 */
const NON_PUBLIC = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4",
  "240.0.0.0/4",
  "255.255.255.255/32",
].map(parseCidr);

export function isPublicIPv4(ip: string): boolean {
  if (!net.isIPv4(ip)) return false;
  return !NON_PUBLIC.some((c) => cidrContains(c, ip));
}

function portList(ports: number[]): string {
  return ports.join(",");
}

/**
 * Compiled, immutable policy for one network manifest. Every decision is
 * keyed by the manager-assigned source service identity (never a guest
 * supplied address). Peer connections require ALL of: a shared network that
 * allows the connection, the source VM's egress allowlist, and the
 * destination VM's ingress allowlist.
 */
export class NetworkPolicy {
  readonly config: NetworkConfig;
  private readonly addrByService = new Map<string, string>();
  private readonly serviceByAddr = new Map<string, string>();
  private readonly dnsApprovals = new Map<
    string,
    Map<string, { ips: Set<string>; expires: number }>
  >();

  constructor(config: NetworkConfig) {
    this.config = config;
    Object.keys(config.services).forEach((name, i) => {
      const ip = intToIp(SERVICE_BASE + SERVICE_OFFSET + i);
      this.addrByService.set(name, ip);
      this.serviceByAddr.set(ip, name);
    });
  }

  get serviceNames(): string[] {
    return Object.keys(this.config.services);
  }

  service(name: string): ServiceDef {
    const svc = this.config.services[name];
    if (!svc) throw new Error(`Unknown service ${JSON.stringify(name)}`);
    return svc;
  }

  addressOf(service: string): string {
    const ip = this.addrByService.get(service);
    if (!ip) throw new Error(`Unknown service ${JSON.stringify(service)}`);
    return ip;
  }

  sharedNetworks(a: string, b: string): string[] {
    const bNets = new Set(this.service(b).networks);
    return this.service(a).networks.filter((n) => bNets.has(n));
  }

  /** Names `src` can resolve for `dst` (only when they share a network). */
  namesFor(dst: string): string[] {
    const svc = this.service(dst);
    return [
      dst,
      `${dst}.${INTERNAL_SUFFIX}`,
      ...svc.networks.flatMap((n) => [
        `${dst}.${n}`,
        `${dst}.${n}.${INTERNAL_SUFFIX}`,
      ]),
    ];
  }

  /**
   * Resolve a guest DNS question against the managed namespace.
   * Returns addresses, `null` for an internal name that does not exist for
   * this source (NXDOMAIN), or `undefined` when the name is external.
   */
  resolveInternal(src: string, rawName: string): string[] | null | undefined {
    const name = rawName.toLowerCase().replace(/\.$/, "");
    if (HOST_ALIASES.has(name)) {
      return this.hostReachable(src) ? [HOST_GATEWAY_IP] : null;
    }
    let base = name;
    let isInternal = false;
    if (base.endsWith(`.${INTERNAL_SUFFIX}`)) {
      base = base.slice(0, -(INTERNAL_SUFFIX.length + 1));
      isInternal = true;
    }
    const parts = base.split(".");
    if (parts.length > 2) return isInternal ? null : undefined;
    const [svcName, netName] = parts as [string, string | undefined];
    if (!this.config.services[svcName] || svcName === src) {
      // Single-label names never leave the group; unknown ones are NXDOMAIN.
      return isInternal || parts.length === 1 ? null : undefined;
    }
    const shared = this.sharedNetworks(src, svcName);
    if (netName !== undefined) {
      if (!this.config.networks[netName]) {
        return isInternal ? null : undefined;
      }
      return shared.includes(netName) ? [this.addressOf(svcName)] : null;
    }
    return shared.length > 0 ? [this.addressOf(svcName)] : null;
  }

  /** Classify an address the guest's network stack handed to the backend. */
  classify(host: string): Destination {
    if (!net.isIPv4(host)) {
      return { kind: "invalid", detail: `unsupported address ${host}` };
    }
    if (host === "127.0.0.1") return { kind: "host" };
    if (cidrContains(SERVICE_CIDR, host)) {
      const service = this.serviceByAddr.get(host);
      return service
        ? { kind: "peer", service }
        : { kind: "invalid", detail: `unassigned service address ${host}` };
    }
    return { kind: "external", ip: host };
  }

  private hostReachable(src: string): boolean {
    const svc = this.service(src);
    if (svc.egress !== "full" && svc.hostServices.length === 0) return false;
    const rules = svc.access.egress;
    return !rules || rules.some((r) => "host" in r.to);
  }

  /** Decide a new TCP connection from `src` to `dest:port`. */
  decide(src: string, dest: Destination, port: number): Decision {
    const svc = this.service(src);
    switch (dest.kind) {
      case "invalid":
        return deny(dest.detail);
      case "peer":
        return this.decidePeer(src, dest.service, port);
      case "host": {
        if (svc.egress !== "full" && !svc.hostServices.includes(port)) {
          return deny(
            `host port ${port} is not in ${src}.hostServices [${portList(svc.hostServices)}]`,
          );
        }
        const rules = svc.access.egress;
        if (rules && !rules.some((r) => "host" in r.to && r.tcp.includes(port))) {
          return deny(`${src}.access.egress has no host rule for tcp/${port}`);
        }
        return allow(`${src} may reach host tcp/${port}`);
      }
      case "external":
        return this.decideExternal(src, dest.ip, port);
    }
  }

  private decidePeer(src: string, dst: string, port: number): Decision {
    if (src === dst) return deny("a service cannot connect to itself via the network");
    const shared = this.sharedNetworks(src, dst);
    if (shared.length === 0) {
      return deny(`${src} and ${dst} share no network`);
    }
    const via = shared.find((n) => {
      const conns = this.config.networks[n]?.connections;
      return (
        !conns ||
        conns.some((c) => c.from === src && c.to === dst && c.tcp.includes(port))
      );
    });
    if (!via) {
      return deny(
        `no connection rule ${src} -> ${dst} tcp/${port} on network(s) ${shared.join(", ")}`,
      );
    }
    const egress = this.service(src).access.egress;
    if (
      egress &&
      !egress.some(
        (r) => "service" in r.to && r.to.service === dst && r.tcp.includes(port),
      )
    ) {
      return deny(`${src}.access.egress does not allow ${dst} tcp/${port}`);
    }
    const ingress = this.service(dst).access.ingress;
    if (
      ingress &&
      !ingress.some(
        (r) =>
          "service" in r.from && r.from.service === src && r.tcp.includes(port),
      )
    ) {
      return deny(`${dst}.access.ingress does not allow ${src} tcp/${port}`);
    }
    return allow(`${src} -> ${dst} tcp/${port} via network ${via}`);
  }

  private decideExternal(src: string, ip: string, port: number): Decision {
    const svc = this.service(src);
    if (svc.egress === "none") {
      return deny(`${src}.egress is "none"`);
    }
    if (svc.egress === "internet" && !isPublicIPv4(ip)) {
      return deny(`${ip} is not a public internet address (${src}.egress is "internet")`);
    }
    const rules = svc.access.egress;
    if (!rules) return allow(`${src}.egress is "${svc.egress}"`);
    const match = rules.find((r) => this.externalRuleMatches(src, r, ip, port));
    return match
      ? allow(`${src}.access.egress allows ${ip} tcp/${port}`)
      : deny(`${src}.access.egress does not allow ${ip} tcp/${port}`);
  }

  private externalRuleMatches(
    src: string,
    rule: EgressRule,
    ip: string,
    port: number,
  ): boolean {
    if (!rule.tcp.includes(port)) return false;
    if ("cidr" in rule.to) return cidrContains(parseCidr(rule.to.cidr), ip);
    if ("dns" in rule.to) {
      const approval = this.dnsApprovals.get(src)?.get(rule.to.dns);
      return Boolean(
        approval && approval.expires > Date.now() && approval.ips.has(ip),
      );
    }
    return false;
  }

  /** Whether `src` may send an external DNS question for `name` at all. */
  decideLookup(src: string, rawName: string): Decision {
    const name = rawName.toLowerCase().replace(/\.$/, "");
    const svc = this.service(src);
    if (svc.egress === "none") {
      return deny(`external DNS blocked: ${src}.egress is "none"`);
    }
    const rules = svc.access.egress;
    if (rules && !rules.some((r) => "dns" in r.to && r.to.dns === name)) {
      return deny(`external DNS blocked: ${name} is not in ${src}.access.egress`);
    }
    return allow(`${src} may resolve ${name}`);
  }

  /**
   * Filter resolved addresses by the source's ceiling and, for DNS selectors,
   * remember which addresses the name approved (bounded by a TTL).
   */
  approveLookup(src: string, rawName: string, ips: string[]): string[] {
    const name = rawName.toLowerCase().replace(/\.$/, "");
    const svc = this.service(src);
    const usable = ips.filter(
      (ip) =>
        net.isIPv4(ip) &&
        !cidrContains(SERVICE_CIDR, ip) &&
        (svc.egress === "full" || isPublicIPv4(ip)),
    );
    if (svc.access.egress?.some((r) => "dns" in r.to && r.to.dns === name)) {
      let perSrc = this.dnsApprovals.get(src);
      if (!perSrc) {
        perSrc = new Map();
        this.dnsApprovals.set(src, perSrc);
      }
      perSrc.set(name, {
        ips: new Set(usable),
        expires: Date.now() + DNS_APPROVAL_TTL_MS,
      });
    }
    return usable;
  }

  /** Whether a host publication reaches `service:guestPort` (static check). */
  decidePublication(service: string, guestPort: number): Decision {
    const ingress = this.service(service).access.ingress;
    if (
      ingress &&
      !ingress.some((r) => "host" in r.from && r.tcp.includes(guestPort))
    ) {
      return deny(`${service}.access.ingress does not allow host tcp/${guestPort}`);
    }
    const published = this.service(service).publish.some(
      (p) => p.guestPort === guestPort,
    );
    return published
      ? allow(`host -> ${service} tcp/${guestPort} via publication`)
      : deny(`${service} does not publish guest port ${guestPort}`);
  }

  /** Whether an exact DNS endpoint rule would allow `name:port` (offline check). */
  decideDnsEndpoint(src: string, name: string, port: number): Decision {
    const lookup = this.decideLookup(src, name);
    if (!lookup.allowed) return lookup;
    const rules = this.service(src).access.egress;
    if (
      rules &&
      !rules.some(
        (r) => "dns" in r.to && r.to.dns === name.toLowerCase() && r.tcp.includes(port),
      )
    ) {
      return deny(`${src}.access.egress does not allow ${name} tcp/${port}`);
    }
    const svc = this.service(src);
    return allow(
      `${src} may connect to ${name} tcp/${port}` +
        (svc.egress === "internet"
          ? " if it resolves to a public address"
          : ""),
    );
  }

  /** Human-readable summary of the compiled topology and policies. */
  describe(): string {
    const lines: string[] = [];
    for (const name of this.serviceNames) {
      const svc = this.service(name);
      lines.push(`${name}  ${this.addressOf(name)}`);
      lines.push(
        `  networks: ${svc.networks.length ? svc.networks.join(", ") : "(none)"}`,
      );
      lines.push(
        `  egress:   ${svc.egress}${svc.hostServices.length ? `, host tcp/${portList(svc.hostServices)}` : ""}`,
      );
      if (svc.publish.length) {
        lines.push(
          `  publish:  ${svc.publish.map((p) => `127.0.0.1:${p.hostPort || "auto"} -> ${p.guestPort}`).join(", ")}`,
        );
      }
      const reachable: string[] = [];
      for (const other of this.serviceNames) {
        if (other === name || this.sharedNetworks(name, other).length === 0) {
          continue;
        }
        reachable.push(other);
      }
      lines.push(
        `  peers:    ${reachable.length ? reachable.join(", ") : "(none)"}`,
      );
      if (svc.access.ingress) {
        lines.push(
          `  ingress allowlist: ${svc.access.ingress.length ? svc.access.ingress.map((r) => `${"host" in r.from ? "host" : r.from.service} tcp/${portList(r.tcp)}`).join("; ") : "(deny all)"}`,
        );
      }
      if (svc.access.egress) {
        lines.push(
          `  egress allowlist:  ${svc.access.egress.length ? svc.access.egress.map((r) => `${Object.entries(r.to).map(([k, v]) => (k === "host" ? "host" : `${k}:${v}`))[0]} tcp/${portList(r.tcp)}`).join("; ") : "(deny all)"}`,
        );
      }
    }
    return `${lines.join("\n")}\n`;
  }
}
