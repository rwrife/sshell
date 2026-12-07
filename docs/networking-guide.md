# VM networking setup and maintenance

**Availability:** today sshell supports single-VM `none`, `local`, `full`, and
loopback port forwarding. Named networks, group manifests, group commands, and
policy diagnostics below are **proposed**, not implemented. Their contract and
delivery gates are in the [networking design](networking-design.md).

## Available today

### Pick the narrowest capability

| Need | Current command |
| --- | --- |
| Offline shell | `sshell --net=none` |
| Offline shell without a host folder | `sshell --net=none --no-mount` |
| Guest access to host loopback services | `sshell --net=local` |
| Unrestricted host-socket networking | `sshell --net=full` |
| Host access to a selected guest TCP port, without guest egress | `sshell --net=none --forward 8080:3000` |

`local` is not a shared-VM network. `full` is not restricted to public internet
addresses. Filesystem mounts and environment forwarding are separate permissions.
Presets can enable `full`; explicitly pass `--net=none` when that is not wanted.
If a preset layer is not cached, preparing it can still require an online builder
VM even when the eventual runtime is offline.

### Serve an offline web app on the host

Run this in a directory containing files safe to serve:

```sh
sshell --net=none --forward 8080:3000 -- sh -c 'cd /work && busybox httpd -f -p 127.0.0.1:3000'
```

Open `http://127.0.0.1:8080` on the host. The server runs inside the Alpine guest;
the host listener reaches its loopback through vsock. Exit with Ctrl+C to stop
the foreground command and its forwarding resources. Do not serve sensitive
directories. Use `--forward 0:3000` for an OS-assigned host port and read the
reported port instead of assuming 8080.

In the SDK, use `SandboxSession.forward(hostPort, guestPort)` and close the
forward or stop the session when finished. No guest Ethernet is needed.

### Reach a host development service from a guest

Bind a host service to `127.0.0.1`, then use `--net=local` and connect from the
guest to `host.sshell.local:<port>` (or `10.0.2.2:<port>`).
This grants access to host loopback generally, not just that one port. Do not use
it for untrusted code when host loopback contains sensitive services.

**There is no supported private multi-VM recipe today.** Publishing a database
on host loopback and using `local` from a frontend exposes that database to host
processes and other loopback-capable guests. It does not satisfy private backend
isolation. Wait for managed groups rather than treating that workaround as a
security boundary.

## Proposed: prepare a managed group

Everything from here onward describes the future workflow. Do not copy these
commands into current production automation.

1. Select the application image or read-only mount that supplies each command.
   Build preset layers explicitly before offline deployment if needed.
2. Create a version-1 JSON manifest using the shapes in the design. Start with
   one named network, no egress, no host services, and no publications.
3. Add a directional `connections` allowlist if members have different trust
   levels. An omitted list allows all member-to-member TCP; `[]` allows none.
4. Publish only the frontend port. Configure the web app with the backend's
   scoped DNS name, not a host port or a hard-coded virtual IP.
5. Validate offline, review effective permissions, then start the foreground
   group from a terminal or a user-owned service supervisor.

```sh
# Proposed commands, unavailable in current releases:
sshell group validate --file ./sshell.network.json
sshell group up --file ./sshell.network.json
```

The minimal example in the design allows two peers to communicate freely.
The frontend/backend example grants only `web -> db:5432` and publishes
`127.0.0.1:8080 -> web:3000`. Services must be listening on guest loopback for
the initial vsock-based transport. Bind/listen behavior for other guest
addresses must be documented and tested before it is advertised.

For the tiered example, configure the application to use:

```text
DB_HOST=db.backend.sshell.internal
DB_PORT=5432
```

Supply credentials through the application's explicit secret mechanism, not
network names, committed manifests, or diagnostic command lines. Networking
does not provision the database, make ephemeral guest data persistent, or
manage application migrations/backups.

### Add only the connectivity required

- **Internet:** set `egress: "internet"` on the specific service. This permits
  public-address TCP plus external DNS, not host/LAN/private-address access.
  Leave database services at the default `none`. For a restricted VM, always
  pair this capability with an explicit `access.egress` endpoint allowlist.
- **Host dependency:** add `hostServices: [{ "port": 9000 }]` only on the service
  needing host loopback port 9000. It connects to `host.sshell.local:9000`.
  This is a separate grant from internet access.
- **Host browser:** add `publish: [{ "hostPort": 8080, "guestPort": 3000 }]`
  only on the frontend. A publication does not grant outbound host access.
- **Another trust domain:** create a second named network and attach only the
  required services. A multi-network VM does not route between networks.
  Do not attach both web and db to an unrestricted second network; that would
  defeat the intended allowlist and v1 validation must reject it.

V1 publication binds only IPv4 host loopback. `0.0.0.0`, LAN exposure, UDP
services, IPv6, and communication across separate group processes are not v1
features. A local host user can still access any published loopback port; use
application authentication when required.

### Restrict an individual VM in both directions

The tiered manifest in the design explicitly permits `web` ingress only from
host publications on guest port 3000 and web egress only to `db:5432`. The
database accepts only `web:5432` and has `access.egress: []`, so it cannot
initiate any new connection. Replies to accepted connections still work.

Per-VM restrictions apply even on an otherwise unrestricted shared network.
Both the sender's egress and receiver's ingress must match. Omitting an array
inherits the network's grants; setting it to `[]` denies all new connections
in that direction. Adding an access rule never creates missing membership,
internet permission, host-service permission, or a publication.

For example, to let a worker initiate only HTTPS connections to one external
API and accept no inbound connections, use this proposed service fragment:

```json
{
  "networks": [],
  "command": ["./worker"],
  "egress": "internet",
  "access": {
    "ingress": [],
    "egress": [
      { "to": { "dns": "api.example.com" }, "tcp": [443] }
    ]
  }
}
```

Replace the example domain with the intended endpoint. Only its approved public
resolved addresses on TCP 443 are eligible; other endpoints, ports, and
arbitrary external DNS queries are denied. Exact public IPv4 CIDRs can be
selected with `{ "cidr": "<public IPv4 CIDR>" }` instead of `dns`; broad CIDRs
grant correspondingly broader access. DNS rules follow changing addresses only
through bounded, validated resolution, never an unrestricted DNS fallback.

**A domain on a shared IP is not an exclusive application endpoint.** These
rules cannot prevent contacting another tenant on the same permitted IP, or
enforce URL paths, TLS names, HTTP methods, or user identity. For that level of
restriction, put a trusted application gateway in a separate VM, give the worker
only a service/port grant to the gateway with `egress: "none"`, and configure the
gateway to authenticate the exact upstream hostname/certificate and allowed
requests. Do not rely solely on proxy environment variables inside an untrusted
VM. This gateway is a separately configured application, not a built-in v1
sshell feature.

## Proposed: verify the topology

Use the group ID printed by `up` in another terminal:

```sh
# Proposed commands:
sshell group inspect --group <id> --json
sshell group check --group <id> --from web --to db --tcp 5432
sshell group check --group <id> --from db --to web --tcp 3000
sshell group check --group <id> --from worker --to-dns api.example.com --tcp 443
```

Expect the first policy check to allow and the reverse check to deny. Run the
worker check only for a manifest defining the optional worker example.
These commands explain policy, not application health. Separately test:

| Check | Expected in the tiered example |
| --- | --- |
| Host `curl http://127.0.0.1:8080` | Web application responds once ready. |
| Application's database health/query from web | Succeeds using the scoped db name. |
| Connection from web to another db port | Denied, even by literal virtual IP. |
| New connection from db to web | Denied; database replies still work. |
| Connection from an unrelated VM | Denied, with no membership/name leak. |
| Host database port | No publication exists; inspect identifies any unrelated host listener separately. |
| Internet/host-loopback probes from db | Denied; use a controlled test target and bounded timeout. |
| Restricted worker -> approved API:443 | Allowed only after validated resolution; application TLS validation is still required. |
| Restricted worker -> any other endpoint/port or arbitrary DNS name | Denied, even when internet capability is enabled. |

Application tests must distinguish a policy denial from "connection refused"
because the target has not started yet. Keep backend health checks inside the
authorized frontend or trusted SDK test harness; do not publish private ports
just to monitor them. Host administrators are trusted and can use management
APIs; lack of a database listener does not exclude administrative access.

## Proposed: operate and maintain

### Routine operation

Keep the manifest in version control without secrets; review membership,
network allowlists, each VM's ingress/egress endpoint allowlists, internet
capability, host-service grants, and publications like code permissions.
Retain an approved manifest revision alongside deployment records. Use a
user-owned supervisor only if a long-running group is needed; the default is
still a foreground process, not an installed daemon.

Use `group inspect` to check endpoint generations, effective permissions,
assigned host ports, configured resource limits, connection counts, and
rate-limited denial reasons. Avoid payload logging. Treat internal addresses as
ephemeral; applications should re-resolve DNS and use bounded reconnect retries
after a group restart.

### Change policy or update sshell

V1 has no live policy reload. Validate a revised manifest offline, stop the old
group, then start the approved revision. This closes existing connections so a
removed permission does not survive in an established stream. Expect downtime;
do not promise rolling network changes.

Before upgrading sshell or unkernel, run the design's acceptance matrix and the
application's frontend/backend smoke test in staging on the target operating
systems. Review address classification and resolver behavior when dependencies
change. Roll back both the executable version and manifest together when
compatibility changes; never recover by enabling unrestricted networking.

### Stop and recover

```sh
# Proposed command; Ctrl+C in the owning terminal also stops the group:
sshell group down --group <id>
```

Stop must close public listeners, active connections, management endpoints, and
VMs. No host routes or firewall rules should need manual removal. If a VM exits
unexpectedly, v1 stops the whole group with a failure status instead of leaving
a partially functioning topology.

After an abrupt process termination, confirm the owner process is gone and
published ports are closed before restarting. Inspect any stale private runtime
metadata and remove only the verified stopped group's record/socket through a
documented cleanup procedure once implemented. Never delete all session files
or kill processes by name. Do not reuse stale endpoint addresses or credentials.
Back up application data independently; restarting a network does not recover
ephemeral files or database contents.

### Troubleshooting

| Symptom | Action |
| --- | --- |
| Unknown `group` command | The installed release does not implement this proposal. Use only the current single-VM features above. |
| Manifest rejected | Fix the reported field, service, network, protocol, or conflicting grant; do not disable validation. |
| Backend name not found | Confirm group and common network; use the scoped name when the short name is ambiguous. Internal names never use external DNS. |
| Policy denied | Use inspect/check to locate missing membership, directional port grant, egress, or host-service permission. |
| Network allows a connection but VM still denies it | Check both source `access.egress` and destination `access.ingress`; either allowlist can deny independently of network rules. |
| Endpoint allowlist works for another domain on the same IP | IP-level policy cannot distinguish shared hosting; use an authenticated application gateway for strict hostname/URL isolation. |
| Policy allows but connection refused | Check the target application's readiness and guest-loopback listener/port. A policy check is not an active probe. |
| Host cannot reach frontend | Check the actual published port, bind failure, owning process, and application listener. |
| Port already in use | Choose another port or `hostPort: 0`; identify the existing owner without terminating unrelated processes. Startup must roll back. |
| A private service is reachable unexpectedly | Stop the group, inspect all shared networks/publications/control servers and explicit proxies, remove the extra grant, then revalidate. |
| Internet works but LAN does not | Expected with `egress: "internet"`; private-address access is not implicitly allowed. |
| Downloads fail in offline runtime | Prepare dependencies separately; do not grant runtime egress merely to hide a missing cached image. |
| High denials or connection limit reached | Inspect bounded counters and application retry behavior; investigate before increasing finite limits. |

For an isolation incident, stop the owning group, retain sanitized effective
configuration, executable/dependency versions, reason codes, and reproduction
steps. Do not log credentials or packet payloads. Treat a policy bypass as a
release blocker, not as an application connectivity workaround.
