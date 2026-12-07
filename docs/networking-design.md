# VM networking design

Status: **implemented**. Operator instructions live in the
[setup and maintenance guide](networking-guide.md). This document explains how
the implementation works and what it guarantees.

## Goals

- Wide-open networking by default for single-VM shells, with a clear warning, so
  the out-of-box experience works for package installs, git, APIs, and local dev
  servers.
- Let multiple VMs share named private networks without exposing them to the host,
  LAN, internet, or each other unless the manifest says so.
- Support tiered topologies, such as a host-published web VM that alone can reach a
  private database VM.
- Per-VM inbound/outbound allowlists for service identities, host ports, CIDRs and
  exact DNS names, applied across every network the VM joins.
- Keep it daemonless and unprivileged on macOS, Linux and Windows: no TAP devices,
  bridges, iptables or admin rights.
- Enforce policy on the host, outside the guest, so root inside a VM cannot
  bypass it.

## Architecture

```text
            sshell network up (one host process)
 ┌───────────────────────────────────────────────────────────────┐
 │ NetworkPolicy (compiled from manifest, immutable)             │
 │                                                               │
 │  VM "web"                          VM "db"                    │
 │  eth0 ─▶ NetStack ─▶ ManagedBackend(src=web)                  │
 │                      │  decide(web, dest, port)               │
 │                      ├─ peer  ──vsock──▶ db.session.vm.connect(5432)
 │                      ├─ host  ──▶ 127.0.0.1:port (hostLoopback)│
 │                      └─ external ─▶ host TCP socket           │
 │  vsock ◀── session.forward(hostPort) ◀── 127.0.0.1:8080 (publish)
 └───────────────────────────────────────────────────────────────┘
```

Each VM gets its own unkernel `NetStack` (user-mode TCP/IP with DHCP and DNS)
with a **managed `NetBackend`** bound to that VM's service identity
(`src/network/backend.ts`). The guest sees an ordinary `eth0` on `10.0.2.0/24`
with gateway `10.0.2.2`. Every outbound TCP connect, DNS lookup and UDP datagram
the guest makes ends up as a call into that backend, which asks the policy
first:

- **Peers.** Destinations in `10.89.0.0/24` are virtual service addresses. Allowed
  connections are bridged to the target VM's own loopback with
  `session.vm.connect(port)` over **vsock**, so no real host port is opened and
  nothing on the host or LAN can reach the peer. The adapter supports backpressure,
  half-close and destroy, so TCP semantics carry through.
- **Host.** `10.0.2.2` is mapped to host `127.0.0.1` (`hostLoopback`) and checked
  against `egress` / `hostServices` / host allowlist rules.
- **External.** Opened as normal host sockets after classification (public,
  private, loopback, link-local, CGNAT, …) and allowlist checks.
- **Publications.** `publish` uses `session.forward`, which listens on host
  `127.0.0.1` and tunnels to guest loopback over vsock. Nothing listens on
  non-loopback host interfaces.

Denials return `ECONNREFUSED` (connect) or `ENOTFOUND` (lookup), so guest
applications fail quickly instead of hanging. Each decision is reported through
an `onFlow` callback (`FlowEvent`), which the CLI logs.

Single-VM `--net=full|local|none` keeps using unkernel's built-in backends. The
managed backend is only installed by `NetworkGroup` via the new
`SandboxSessionOptions.netDevice` hook.

## Addressing and naming

- Service `i` (manifest order) gets `10.89.0.(10+i)`. Addresses are deterministic
  but are a convenience, not an identity. The backend knows the source because
  each VM has a dedicated backend instance.
- The resolver answers `svc`, `svc.<net>`, `svc.sshell.internal` and
  `svc.<net>.sshell.internal` only when the requester and the target share a
  network. Otherwise it returns NXDOMAIN, so the existence of non-shared services
  is not disclosed.
- `host.sshell.internal`, `host.sshell.local`, `host.docker.internal` and
  `10.0.2.2` mean the host.

## Policy evaluation (`src/network/policy.ts`)

`decide(src, destination, port)` classifies the destination, then:

1. **Peer.** At least one shared network must allow `src → dst:port`. A network
   with no `connections` allows all members; otherwise a directional rule
   must match. Then `src.access.egress` (if defined) must contain
   `{service: dst}` for the port, and `dst.access.ingress` (if defined) must
   contain `{service: src}`. Network grants are additive; per-VM lists only narrow.
2. **Host.** Needs `egress: "full"` or the port in `hostServices`, then a
   `{host: true}` egress rule if `access.egress` is defined.
3. **External.** `egress: "none"` denies. `"internet"` admits only public IPv4.
   `"full"` admits anything. If `access.egress` is defined, a `cidr` rule
   must match, or a `dns` rule whose name this VM resolved to this exact address
   within the last 5 minutes (`approveLookup`).
4. **Invalid** (unassigned addresses in the service subnet, non-IPv4): deny.

`decideLookup` mirrors this for DNS. Lookups that could never lead to an allowed
connection are refused before any query leaves the host.

`decidePublication` requires an ingress `{host: true}` rule when `access.ingress`
is defined, and `parseNetworkConfig` rejects manifests that would publish a
blocked port.

UDP: peer UDP is always denied. External UDP is relayed only for services
with `egress: "full"` and no `access.egress`, because per-datagram DNS-based
allowlisting is not meaningful.

## Lifecycle (`src/network/group.ts`)

`NetworkGroup.start(config)`:

1. Boots every VM (in manifest order), each with its own managed backend. Peers
   are resolved lazily through a shared map, and no command runs until all VMs
   are up.
2. Runs each service's `command` in the background, with output prefixed
   `[name]`.
3. Publishes forwards.

A failure at any step stops everything already started. `stop()` is idempotent:
it closes each service's command and stops its VM, which also closes its
forwards. Policies are immutable for the
group's lifetime. To change them, restart.

## Threat model

Trusted: the host user and the sshell process. Untrusted: everything inside every
VM, including root.

- A VM cannot reach another VM, the host, or the network except through its own
  backend. There is no shared L2 segment and no raw packet path.
- A VM cannot impersonate another service, because the source identity is fixed
  when the backend is constructed.
- DNS rebinding against `dns` allowlists is bounded: approval is per VM, per
  exact name, per resolved address, with a TTL. `"internet"` additionally blocks
  private and metadata ranges even when a name resolves to them.
- Published ports bind host loopback only, so other local users or processes on
  the host can connect to them. Do not publish sensitive admin interfaces.
- Single-VM `--net=full` (the default) is deliberately unrestricted, including
  host loopback and cloud metadata. The launch warning makes this visible, and
  `--net=local` / `--no-net` or a manifest with `egress: "internet"` restrict it.
  The host-only commit/control endpoints stay protected by their per-session
  token, not by network isolation.

## Out of scope

IPv6, ICMP, raw sockets, broadcast/multicast, peer UDP, cross-host overlays,
live policy reload, and bandwidth shaping.
