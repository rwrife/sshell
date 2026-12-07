# Advanced VM networking design

Status: **proposed; not implemented**. This document defines the networking
roadmap, not new runtime guarantees. See the [operator guide](networking-guide.md)
for current commands and future setup/maintenance procedures.

## Goals and boundaries

- Preserve the offline, daemonless, unprivileged default on macOS, Linux, and
  Windows. A plain `sshell` invocation must not change.
- Let multiple VMs share a named private network without exposing their services
  to the host, LAN, internet, or unrelated sshell groups.
- Support a host-accessible frontend that alone can initiate connections to a
  private backend, including port-level restrictions.
- Allow each VM to restrict both inbound and outbound connections to specific
  service identities, host ports, and external DNS/IP endpoints. A VM's own
  restrictions apply across every network it joins.
- Make simple sharing a one-network configuration; make stricter isolation
  explicit and inspectable rather than dependent on guest firewall rules.
- Use one configuration and enforcement engine for CLI and SDK consumers.

This is a user-space **socket network**, initially IPv4 TCP, not an Ethernet
bridge. Broadcast, multicast, raw sockets, ICMP, IPv6, UDP services, host TAP
devices, VPNs, cross-host overlays, and Kubernetes-style orchestration are not
initial features. Unsupported protocols must fail closed, not bypass policy.
DNS is a narrowly scoped exception: the managed resolver must support the
guest's DNS transport without exposing arbitrary UDP forwarding.

The host process and its owner are trusted. They can inspect VM memory, invoke
SDK methods, and change configuration. "Not accessible from the host" means no
automatically reachable host socket or route, not protection from the machine's
administrator. An authorized frontend can relay backend data; network policy
cannot stop intentional application-layer proxying or replace authentication.

## Existing behavior to preserve

| Interface | Current behavior |
| --- | --- |
| `--net=none` (default), `--no-net` | No guest Ethernet device; guest loopback and host-controlled vsock still work. |
| `--net=local` | Guest can reach host IPv4 loopback through `10.0.2.2` and host aliases; external destinations and external DNS are blocked. |
| `--net=full`, bare `--net` | Existing direct host-socket backend, not an internet-only firewall. |
| `--forward 8080:3000` | Host `127.0.0.1:8080` forwards to guest loopback port 3000 over vsock, even with `--net=none`. |
| `--no-mount` | Filesystem isolation; independent of networking. |

Implementation anchors:

- `src/backend/types.ts`: `NetworkMode`, `SandboxOptions`.
- `src/backend/session.ts`: `resolveNetworkMode`, `createNetDevice`,
  `SandboxSession` lifecycle.
- `src/backend/forward.ts`: host listener and `KernelInstance.connect` transport.
- `src/cli.ts`, `src/presets/index.ts`: flags and preset resolution.
- `test/isolation.test.ts`: existing live network isolation coverage.

Do not silently redefine `local` as VM sharing or `full` as filtered internet.
Presets currently request `full`; managed networking must not inherit that
permission implicitly.

## User model

### Single-VM use remains unchanged

Existing flags, SDK options, Notes, MCP, control-server access, and vsock
forwarding retain their behavior. A private VM does not require a virtual
network merely to expose one selected web port to the host.

### Managed groups add named private networks

A proposed `sshell group` command owns several VMs and their network fabric in
one foreground process. Networks and service names are scoped to that group;
the same names in another group do not establish connectivity. Starting a group
requires no background daemon, root privileges, host routes, or OS firewall edits.

Initial scope: all participating VMs are owned by this one process. Attaching
independently launched CLI sessions is deferred until there is an authenticated
local broker design; do not simulate it by opening host ports.

Each service joins zero or more networks. The common case is:

```json
{
  "version": 1,
  "networks": { "app": {} },
  "services": {
    "web": { "networks": ["app"], "command": ["./web"] },
    "worker": { "networks": ["app"], "command": ["./worker"] }
  }
}
```

All configuration in this design is **proposed JSON**, not accepted by today's
CLI. Paths are relative to the manifest. Guest commands must exist in the
selected image or an explicitly configured read-only application mount.
Group services default to Alpine, no host filesystem mount, no forwarded
environment, no publication, and no external network access. Preset image
preparation is separate from runtime permissions and needs an explicit online
build step when cached layers are unavailable.

### Separate membership, reachability, egress, and publication

| Control | Default | Meaning |
| --- | --- | --- |
| Network membership | No memberships unless listed | Defines which peers may be eligible for communication. |
| Network `connections` | Omitted: all members may initiate TCP to each other | Optional directional allowlist, replacing that network's all-member default. An empty list denies all peer initiation. |
| Service `egress` | `none` | `internet` explicitly enables public-address TCP egress and external DNS; it does not enable host, LAN, or other private destinations. |
| Service `hostServices` | Empty | Explicit host-loopback TCP ports reachable from that service. |
| Service `publish` | Empty | Explicit host-loopback listeners forwarding to selected guest ports. |
| Service `access.ingress` / `access.egress` | Omitted: inherit the grants above | Optional per-VM directional allowlists that further restrict all applicable grants. An empty array denies every new connection in that direction. |

Managed groups reject legacy `netMode`/`enableNet` overrides and `--net` flags.
`egress` initially accepts only `none` and `internet`; use standalone legacy
`full` if unrestricted host-socket behavior is truly needed. The SDK must reject
conflicting managed and legacy options as well.

Rules use service identities, not guest-provided source IPs. TCP responses on
an established allowed connection are permitted; they do not authorize a new
reverse connection. Multiple memberships do not make a VM a router.

### Restrictive per-VM endpoint policy

The network rules are a ceiling, not a way around an individual VM's policy.
For a peer connection, require **all three**: the network allows it, the source
VM's egress allows it, and the destination VM's ingress allows it. An explicit
deny-by-omission at either VM wins across every network. A publication also
requires the destination VM's ingress permission for `host`; guest-to-host and
internet connections must pass the source VM's egress policy.

An omitted directional array inherits existing grants for simple configurations.
Once supplied, that array is a complete allowlist, not an additive hint. `[]`
blocks all new connections in that direction. Replies remain stateful; an
ingress-only server can reply without opening outbound connections.

Proposed rule shape:

```json
{
  "egress": "internet",
  "access": {
    "ingress": [
      { "from": { "service": "web" }, "tcp": [5432] }
    ],
    "egress": [
      { "to": { "dns": "api.example.com" }, "tcp": [443] },
      { "to": { "cidr": "203.0.113.8/32" }, "tcp": [443] }
    ]
  }
}
```

This is a policy fragment illustrating selectors, not a recommended database
policy. `203.0.113.8` is a documentation address and remains blocked by the
public-egress classifier; it is not a working external endpoint. Real public
addresses must pass that classifier even when explicitly allowlisted.

Every rule has exactly one selector and a nonempty array of exact TCP ports
from 1 through 65535. Initial selectors are:

| Direction | Selector | Meaning |
| --- | --- | --- |
| Either | `{ "service": "web" }` | The manager-authenticated service identity in this group; membership/network rules still apply. |
| Ingress | `{ "host": true }` | Connections through this VM's explicit loopback publications only; not arbitrary management calls. |
| Egress | `{ "host": true }` | Host loopback, intersected with this service's declared `hostServices` ports. |
| Egress | `{ "dns": "api.example.com" }` | Exact approved external DNS name, resolved and checked as described below; no wildcard/suffix matching. |
| Egress | `{ "cidr": "<public IPv4 CIDR>" }` | Approved public destination addresses, still subject to the external-address safety checks. |

Reject invalid/mixed selectors, unsupported ingress DNS/CIDR selectors,
wildcards, empty port lists, and references to other groups. There are no
implicit "allow all" entries or rule ordering surprises. Matching entries
within one array are a union; independent network, source, destination, egress,
and publication restrictions are an intersection.

`egress: "internet"` remains the external capability ceiling; adding
`access.egress` narrows it to selected external endpoints. It never allows an
external endpoint with `egress: "none"`; peer and explicit host-service access
remain independent. Likewise an `access` entry cannot create a publication,
host-service grant, or network membership. Inspect must display the resulting
intersection, not just the original rule text.

For a DNS endpoint allowlist, resolve only exact permitted external names for
that source VM, follow bounded CNAME chains, validate all final addresses, and
track the approved addresses per source/name with bounded TTLs. Reject arbitrary
external DNS questions instead of providing a DNS-exfiltration channel to a VM
that only needs one API. An explicit peer/host-only egress allowlist permits no
external DNS at all. Cached or literal-IP connections still require a current
allowed destination and port; stale DNS approvals expire for new connections.

**Enforcement limit:** DNS selectors authorize resolved IP endpoints, not TLS
identities or HTTP URLs. A permitted IP may host other domains/tenants, and a
guest can choose a different HTTP Host header or TLS SNI. Short DNS TTLs also
cannot retroactively prove the identity of an existing socket. Do not market
this as strict domain/URL isolation. Workloads requiring that guarantee must
use a trusted application gateway/proxy with upstream hostname, TLS certificate,
and optional method/path enforcement; give the VM access only to that gateway
service and leave its internet egress disabled. Transparent TLS interception,
hostname inspection heuristics, and guest-configured proxy environment variables
are not substitutes for that boundary.

Host ingress cannot distinguish individual local applications/users using the
same loopback listener. Use application authentication or an authenticated
gateway if a particular host client must be the only caller. The trusted host
administrator remains outside the isolation boundary.

### Required frontend/backend topology

```json
{
  "version": 1,
  "networks": {
    "backend": {
      "connections": [
        { "from": "web", "to": "db", "tcp": [5432] }
      ]
    }
  },
  "services": {
    "web": {
      "networks": ["backend"],
      "command": ["./web"],
      "publish": [{ "hostPort": 8080, "guestPort": 3000 }],
      "access": {
        "ingress": [{ "from": { "host": true }, "tcp": [3000] }],
        "egress": [{ "to": { "service": "db" }, "tcp": [5432] }]
      }
    },
    "db": {
      "networks": ["backend"],
      "command": ["./database"],
      "access": {
        "ingress": [{ "from": { "service": "web" }, "tcp": [5432] }],
        "egress": []
      }
    }
  }
}
```

The web app uses `db.backend.sshell.internal:5432` as its database endpoint.
Only `web` can initiate that database connection. Host browsers use
`http://127.0.0.1:8080`; there is no database host listener. Neither VM can reach
host services, the LAN, or the internet by default. `db` cannot initiate a new
connection to `web`. A third VM does not gain access merely by knowing the name
or address.

Network membership alone is intentionally less restrictive in the simple
example above. Use `connections` whenever a network has different trust tiers.
Permissions across shared networks are additive: an unrestricted second shared
network would allow connections denied by the backend allowlist. Validation
must detect and reject such shadowed restrictions in v1, with the exact service
pair and alternate network in the error.

## Architecture and enforcement

```text
host browser -> 127.0.0.1:8080 -> existing vsock transport -> web:3000
                                                           |
                                                per-VM NetStack
                                                           |
                                        managed policy + identity
                                                           |
                                          virtual TCP destination
                                                           |
                                          db vsock -> db:5432
```

### Control plane

Introduce an in-process `NetworkManager` with group-scoped service registration,
endpoint allocation, policy compilation, DNS, connection tracking, and teardown.
A typed managed-network option on `SandboxSessionOptions` attaches one session
identity to this manager. Neither identity nor policy comes from guest files.
The manager owns networking resources; sessions own their VM lifecycle.

The manifest parser is strict and versioned: reject unknown fields, unsupported
versions, invalid names/ports, duplicate endpoints, dangling services/networks,
rules between nonmembers, conflicting aliases, unsupported protocols, and
ambiguous policy before booting a VM. Reject duplicate JSON keys rather than
silently accepting a last value. Set bounded manifest and rule sizes.
Never silently fall back to `directBackend` when setup fails.

### Data plane and dependency gate

Implement a `NetBackend` per source VM under `NetStack`, reusing the dependency's
existing guest TCP stack. Map a virtual destination to a registered target VM
and connect to its guest port over `KernelInstance.connect`, without binding a
host listener. Reuse a shared, tested stream-pump helper extracted from
`forwardPort` for backpressure, half-close, cancellation, and cleanup.

**First implementation gate:** demonstrate two live VMs exchanging TCP bytes
through this path on all three supported operating systems. Verify that
`NetStack` passes the intended virtual destination to the backend without
rewriting it into a host-loopback escape, that endpoint addresses are routable
from the guest, and that vsock can reach the documented target loopback ports.
Verify DNS responses and guest initialization as well. If the dependency cannot
do this, record the missing API and implement/contribute an adapter before
shipping managed networks. Do not claim a bridge exists because host-port
forwarding works.

### Addresses and naming

- Allocate a stable-for-group-lifetime IPv4 endpoint per service per network
  from a manager-owned private pool, distinct from the existing `10.0.2.x`
  gateway/DNS/DHCP addresses. No host route is installed. Final pool and guest
  route setup are selected by the dependency spike, not a hard-coded assumption.
- Resolve `<service>.<network>.sshell.internal` only for members of that
  network. Short service names work only when unambiguous in the caller's
  memberships. Ambiguity is an error, never round-robin across trust domains.
- DNS membership visibility does not grant port access. Check policy again for
  literal-IP connections. Never consult external DNS for an internal suffix.
- Reserve host aliases for explicit `hostServices`. Guest loopback remains the
  guest's own loopback; a host alias maps only to approved host ports.
- Endpoint addresses are not durable IDs. Restarted endpoints get a new
  generation; invalidate DNS and terminate connections to the old generation
  before an address is reused. Do not automatically replay writes or reconnect.

### Policy decision order

1. Authenticate the source by its manager-created backend binding.
2. Classify the destination as internal endpoint, reserved infrastructure,
   explicit host service, or external address. Unassigned internal addresses
   are denied, not treated as internet.
3. Internal: require a common network, an allowed directional TCP rule, source
   VM egress permission, and destination VM ingress permission.
   The dependency's network infrastructure is handled internally, not as a
   general socket exception.
4. Host: allow only a declared host-loopback port for this service, intersected
   with its per-VM egress allowlist. Publication separately requires target
   ingress permission and uses the guest port in its policy check.
5. External: require `egress: "internet"`, a public destination, and a matching
   per-VM egress entry when that array is present. Deny
   loopback, RFC1918, link-local/metadata, carrier-grade NAT, multicast,
   unspecified, reserved, and    manager/gateway ranges. Apply an explicit,
   maintained special-use address classification, not just an RFC1918 check.
6. Otherwise deny, emit a bounded diagnostic, and never retry with broader
   permissions.

For external DNS, resolve on the host only for services with internet egress.
Validate every returned address and the actual address used to connect; pin
the permitted address for that connection to prevent DNS-rebinding/TOCTOU
bypasses. Internal names and IPs must never enter the direct host backend.
IPv6, IPv4-mapped IPv6, alternate numeric forms, and unsupported address families
must be normalized safely or rejected. A host proxy or explicit relay can
provide additional connectivity: document that capability rather than claiming
the network can constrain a trusted intermediary.

### Publication and management channels

Reuse loopback-only vsock publication. `publish` accepts `hostPort` (0 for an
OS-selected port) and `guestPort`; TCP only. Report assigned ports after binding.
Port conflicts abort startup and roll back all listeners and VMs already
created. Wildcard/LAN binds are not part of v1. Publication does not grant the
VM outbound access to the host.

The SDK can still use `connect`, `fetch`, exec, and existing control/MCP methods
as trusted management operations. Group startup must not automatically create
a control server or register every private VM in the existing live-session
file. An existing control server is a separate host exposure and must be
included in inspection output when explicitly enabled.

### Lifecycle and resource limits

Validate, reserve endpoint identities, boot VMs with backends attached, then
activate peer traffic and bind publications. On failure, reverse every acquired
resource; report both the original error and cleanup failures. A running group
does not imply application readiness. Clients use bounded retries; health-based
startup ordering can follow later.

One foreground process owns the group. On SIGINT/SIGTERM, stop admission, close
listeners and active streams, release endpoint generations, then stop VMs.
On an unexpected VM exit, revoke its endpoints immediately, close related
streams, and terminate the group with a nonzero status in v1. Unexpected manager
failure cannot leave working networking in separate VM processes.
Default memory/CPU settings and resource caps are explicit in `group inspect`.

Bound connections per service and group, pending dials, DNS cache entries,
buffered bytes, dial/idle/shutdown timeouts, and diagnostic retention. The
implementation PR must choose and test finite defaults before release.
No payload capture or environment/secret logging. Expose allowed/denied counts
and reason-coded recent events; make denied-event logging rate-limited.

## Proposed CLI, SDK, and compatibility contract

```text
sshell group validate --file ./sshell.network.json
sshell group up --file ./sshell.network.json
sshell group inspect --group <id> --json
sshell group check --group <id> --from web --to db --tcp 5432
sshell group down --group <id>
```

`up` remains in the foreground and prints an opaque group ID. The other runtime
commands require a per-group local management endpoint, not network data-plane
listeners. Use a user-private Unix socket on Unix and an owner-restricted named
pipe on Windows; authenticate the owning user and require an unguessable
per-group credential stored with restrictive permissions. Requests are bounded,
versioned, and limited to inspection/check/stop; arbitrary guest exec and dynamic
joins are not implied. Failure to establish the required access controls aborts
startup. Runtime metadata is separate from the existing single-session file,
contains no application secrets, and is removed on shutdown.

`validate` is offline and does not boot VMs. `check` reports a policy decision
without opening a connection; diagnostics must clearly distinguish it from
an active application health probe. Extend `--to` with mutually exclusive
`--to-dns`, `--to-ip`, and `--to-host` selectors for egress checks; use
`--from-host` for publication checks. Explain each network/source/destination
decision, including an explicit VM allowlist denial. DNS checks report whether
they used a current resolved set or evaluated only the configured name rule;
offline validation never claims to verify a live DNS destination.
`inspect` includes effective policies,
memberships, service state/generation, publications, egress, management
exposures, resource limits, and bounded counters.

Export typed manager/configuration/lifecycle APIs through `src/index.ts`; CLI
and SDK use the same validated representation. Stop/detach are idempotent.
Existing `NetworkMode`, `enableNet`, `SandboxSession.forward`, and
`getActiveForwards` remain backward compatible. Rebuild committed `dist/` for
implementation changes. Include these guides in the published package when
managed networking ships; until then the README links to repository docs.

## Delivery plan and release gates

| Phase | Deliverable | Required exit evidence |
| --- | --- | --- |
| 0: dependency spike | Two live VMs, virtual destination routing, internal DNS, vsock transport | Passing TCP round-trip and denied destination probes on macOS, Linux, Windows; documented upstream API gaps resolved. |
| 1: core SDK | Manager, identity/address lifecycle, strict config, network and per-VM ingress/egress allowlists, endpoint DNS, explicit egress/host services, bounded streams | Positive and negative policy tests and real-VM integration tests; no host listener for private endpoints. |
| 2: usable groups | Foreground CLI, authenticated management endpoint, inspect/check/down, publications, preset handling | Executable frontend/backend fixture, CLI/SDK parity, rollback/crash/port-collision tests on all supported OSes. |
| 3: release and operations | Final limits, bundled executable coverage, runnable guide and migration notes | Acceptance matrix below passes on all OSes; existing isolation, Notes, MCP, preset-cache, and forwarding suites remain passing. |
| Later, separately scoped | UDP services, optional LAN publications, independent-session broker, IPv6 or native backends | Capability-specific design and isolation tests; never enable through implicit fallback. |

Do not expose a partially enforced public CLI or advertise managed networking
until phases 0-3 pass. UDP transport may be investigated earlier, but UDP service
configuration must be rejected until it has equivalent enforcement and tests.

### Required acceptance matrix

Use controlled host/guest test servers, not public internet availability.
Every denied connection needs a bounded deadline and an explicit negative
assertion; a DNS failure alone does not demonstrate blocked IP access.

| Probe | Expected result |
| --- | --- |
| Plain single VM and all legacy flags | Existing behavior unchanged, including preset overrides. |
| Two members of a default private network | TCP succeeds by scoped DNS and literal virtual IP; no external access. |
| Host -> published web port | Succeeds, including when web has no egress. |
| Web -> db:5432 in tiered example | Succeeds by scoped DNS and literal virtual IP. |
| Web -> other db ports; db -> new web connection | Denied; responses on web's existing db connection work. |
| Unrelated VM/group -> db, guessed name/address | Denied, even when group/service names match. |
| Host -> db | No listener/route created; no automatic control/MCP exposure. |
| Internal DNS and literal IP with no membership | Denied without an external DNS lookup or host-socket attempt. |
| Internet-enabled web -> private/metadata/gateway/IPv6 aliases | Denied; public test destination allowed through controlled transport. |
| DNS rebinding, multiple A records, alternate IP spellings | Denied or canonicalized and rechecked at connect time. |
| Explicit host service grant | Only its declaring source and selected port succeed; no reverse grant. |
| Per-VM ingress/egress on an otherwise open shared network | Only selected peers and ports succeed; either VM's omitted match denies, independent of other memberships. |
| Empty VM ingress or egress array | Denies every new connection in that direction, including publication/external paths as applicable; established replies work. |
| VM restricted to one external endpoint | Selected address/port works; other public endpoints/ports and unapproved DNS questions fail. |
| DNS endpoint expiry/CNAME/rebinding | Bounded resolution, private targets denied, expired approvals cannot create new sockets; shared-IP hostname limitation documented. |
| VM allowed only a trusted gateway service | Direct internet, alternative DNS/IP endpoints, and other peers denied; gateway authenticates the permitted upstream application endpoint. |
| Multi-network service and shadowed allowlist | No routing/transit; conflicting additive permissions rejected. |
| Restart, endpoint reuse, VM crash, process termination | No stale authorization, connections, listeners, or reconnect/replay. |
| Bind failure, canceled boot, partial startup, double stop | Full rollback, actionable error, idempotent teardown. |
| Saturation, slow peer, half-close, aborted dial | Bounded resources, correct stream behavior, no silent data loss. |
| Unauthorized local management client | Rejected on every OS; metadata cannot grant a different user control. |
| npm/SEA distribution | Same isolation and supported capabilities; no undeclared runtime daemon or privilege requirement. |
