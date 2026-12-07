# VM networking setup and maintenance

sshell has two layers of networking:

1. **Single-VM modes** (`sshell`, `serve`, `mcp`): one VM with `full` (default),
   `local`, or `none` networking, plus loopback port forwarding.
2. **Managed private networks** (`sshell network`): several VMs started from one
   JSON manifest. They share named private networks, follow directional connection
   rules and per-VM ingress/egress allowlists, and are published to the host only
   when you ask.

How it works internally is covered in the [networking design](networking-design.md).

## 1. Single-VM networking

### The default is wide open

Out of the box, `sshell` boots with `--net=full`. The guest can open TCP
connections to anything the host can reach: the internet, your LAN, cloud
metadata endpoints, and services on the host's loopback via `10.0.2.2` /
`host.sshell.local`. Because that is a lot of access, sshell prints a warning on
stderr whenever full networking is used without an explicit `--net` flag:

```text
sshell: warning: networking is wide open (--net=full): this VM can reach the internet,
        your LAN and services on this machine's loopback (via 10.0.2.2).
        ...
```

To silence it, do one of these:

| Want | Command |
| --- | --- |
| Keep full networking, acknowledge it | `sshell --net` (or `--net=full`) |
| Keep full networking everywhere, no warning | `export SSHELL_NO_NET_WARNING=1` |
| Only host loopback services | `sshell --net=local` |
| No network at all | `sshell --no-net` (or `--net=none`) |

`sshell app notes` and SDK sessions (`SandboxSession.start`) are not affected.
They stay offline unless you pass a network mode explicitly.

### Pick the narrowest mode

| Need | Command |
| --- | --- |
| Offline shell | `sshell --no-net` |
| Offline shell without a host folder | `sshell --no-net --no-mount` |
| Guest access to host loopback services only | `sshell --net=local` |
| Unrestricted networking | `sshell --net` |
| Host access to one guest TCP port, with no guest egress | `sshell --no-net --forward 8080:3000` |

`--forward` always goes over vsock, so it works even with `--no-net`. Use
`--forward 0:3000` to get an OS-assigned host port; the chosen port is printed.

## 2. Managed private networks

Use a manifest when you need more than one VM, or finer control than
`full`/`local`/`none`.

### Quick start

Save this as `sshell.network.json`. It is the same file as
[`examples/networks/shared.network.json`](../examples/networks/shared.network.json):

```json
{
  "version": 1,
  "networks": { "lab": {} },
  "services": {
    "alpha": { "networks": ["lab"] },
    "beta": { "networks": ["lab"] }
  }
}
```

```sh
sshell network validate            # parse + print the compiled topology
sshell network up --shell alpha    # boot both VMs, open a shell in alpha
# inside alpha, any TCP port on beta is reachable by name:
nc -w 2 beta 9000
```

A network without `connections` is open: every member can reach every other
member on any TCP port. Services that share no network cannot see each other at
all. Their names don't resolve and their addresses are refused.

### Web app reachable from the host, database reachable only from the web app

This is [`examples/networks/web-db.network.json`](../examples/networks/web-db.network.json):

```json
{
  "version": 1,
  "networks": {
    "backend": {
      "connections": [{ "from": "web", "to": "db", "tcp": [5432] }]
    }
  },
  "services": {
    "web": {
      "networks": ["backend"],
      "egress": "internet",
      "command": "…start the web server on 8080…",
      "publish": [{ "hostPort": 8080, "guestPort": 8080 }],
      "access": { "ingress": [{ "from": { "host": true }, "tcp": [8080] }] }
    },
    "db": {
      "networks": ["backend"],
      "egress": "none",
      "command": "exec nc -lk -p 5432 -e /bin/echo hello-from-db",
      "access": {
        "ingress": [{ "from": { "service": "web" }, "tcp": [5432] }],
        "egress": []
      }
    }
  }
}
```

```sh
sshell network up examples/networks/web-db.network.json
curl http://127.0.0.1:8080/        # -> web says: hello-from-db
```

The result:

- The host reaches `web` on `127.0.0.1:8080`, and only on loopback.
- `web` reaches `db:5432`. `db` cannot open connections to `web`, because the
  network only allows `web -> db`.
- `db` has no internet, no host access, no external DNS (`egress: "none"`), and
  an empty egress allowlist.
- `db` is never published, so the host has no listener for it.
- `web` may reach public internet addresses but not your LAN, host loopback or
  cloud metadata (`egress: "internet"`).

### Highly restrictive per-VM endpoint allowlists

[`examples/networks/allowlist.network.json`](../examples/networks/allowlist.network.json)
locks an agent VM down to two HTTPS APIs and one host service:

```json
{
  "version": 1,
  "services": {
    "agent": {
      "egress": "internet",
      "hostServices": [11434],
      "access": {
        "ingress": [],
        "egress": [
          { "to": { "dns": "api.github.com" }, "tcp": [443] },
          { "to": { "dns": "registry.npmjs.org" }, "tcp": [443] },
          { "to": { "host": true }, "tcp": [11434] }
        ]
      }
    }
  }
}
```

Every other DNS name returns NXDOMAIN, and every other address/port is refused.

### Manifest reference

Top level: `{ "version": 1, "networks": {…}, "services": {…} }`. Unknown fields
are rejected, so typos fail loudly.

**`networks.<name>`**

| Field | Meaning |
| --- | --- |
| `connections` | Optional list of `{ "from": svc, "to": svc, "tcp": [ports] }`. Omitted: all members ↔ all members, any port. Present: only the listed directions/ports. `[]` blocks all peer traffic on that network. |

**`services.<name>`**

| Field | Default | Meaning |
| --- | --- | --- |
| `distro` | `"alpine"` | `"alpine"` or `"debian"` |
| `networks` | `[]` | Networks this VM joins |
| `command` | none | Shell command (string, or argv array) started after boot. Output is prefixed `[name]` |
| `env` | `{}` | Environment for `command` and `--shell` |
| `mount` | none | Host directory mounted copy-on-write at `/work` (changes are discarded). Relative to the manifest |
| `cpus`, `memory` | runtime default | VM resources (`memory`: `512`, `"512m"`, `"1g"`, max 4 GiB) |
| `egress` | `"full"` | Ceiling for non-peer traffic: `"full"` (anything), `"internet"` (public IPv4 only: no RFC 1918, loopback, link-local/metadata, CGNAT, multicast), `"none"` |
| `hostServices` | `[]` | Host loopback TCP ports allowed via `host.sshell.internal` / `10.0.2.2` when `egress` is not `"full"` |
| `publish` | `[]` | `{ "hostPort", "guestPort" }`: listen on host `127.0.0.1:hostPort`. `hostPort: 0` picks a free port |
| `access.ingress` | absent | When present, a complete allowlist of `{ "from": {"service": x} \| {"host": true}, "tcp": [...] }`. `[]` denies all inbound |
| `access.egress` | absent | When present, a complete allowlist of `{ "to": {"service": x} \| {"host": true} \| {"cidr": "a.b.c.d/n"} \| {"dns": "exact.name"}, "tcp": [...] }`. `[]` denies all outbound |

Names are lowercase letters, digits and `-`. `host`, `gateway`, `dns` and
`sshell` are reserved.

### How a connection is decided

A **peer** connection `src → dst:port` is allowed only if all of these hold:

1. `src` and `dst` share at least one network whose `connections` allow it
   (or have no `connections`). If several shared networks exist, any one of them
   may grant the connection.
2. `src.access.egress`, if present, has a `{service: dst}` rule with `port`.
3. `dst.access.ingress`, if present, has a `{service: src}` rule with `port`.

A **host** connection (to `10.0.2.2` / `host.sshell.internal`) needs `egress: "full"`
or the port in `hostServices`, plus a `{host: true}` egress rule if
`access.egress` is present.

An **external** connection must pass the `egress` ceiling and, if
`access.egress` is present, match a `cidr` rule or a `dns` rule. A `dns` rule
only matches addresses the VM itself resolved for that exact name in the last
5 minutes.

A **publication** works only when `access.ingress` is absent or contains a
`{host: true}` rule for the guest port. Manifests that publish a port the
ingress list does not allow are rejected at validation.

Identity is assigned by sshell when each VM is booted. A VM cannot spoof another
service's identity, because every VM has its own policy-enforcing network
backend.

### Name resolution

Inside a VM, peers on a shared network resolve as `name`, `name.<network>`,
`name.sshell.internal` and `name.<network>.sshell.internal`. Service addresses
are stable per manifest order (`10.89.0.10`, `.11`, …). Non-shared or unknown
service names return NXDOMAIN. `host.sshell.internal` resolves to `10.0.2.2` only
when the VM may reach the host. External names are resolved by the host
resolver, subject to the rules above.

### Limits

- TCP only between services. UDP (other than DNS) is relayed only for services with
  `egress: "full"` and no `access.egress`.
- IPv4 only.
- Up to 200 services and 1024 rules per list.
- All VMs run inside one `sshell network up` process. Stopping it stops them all.

## 3. Operating and maintaining a network

### Validate before every change

```sh
sshell network validate path/to/manifest.json
```

This command boots nothing. It rejects unknown fields, dangling names, rules
that reference non-members, duplicate host ports, and publications blocked by
ingress lists. It then prints each service's address, networks, peers, egress
ceiling and allowlists. Run it in CI next to your manifest.

### Explain a decision

```sh
sshell network check web-db.network.json --from web --to db --port 5432
# ALLOW: web -> db tcp/5432 via network backend
sshell network check web-db.network.json --from db --to web --port 8080
# DENY: no connection rule db -> web tcp/8080 on network(s) backend
sshell network check web-db.network.json --from host --to db --port 5432
sshell network check allowlist.network.json --from agent --to-dns api.github.com --port 443
sshell network check allowlist.network.json --from agent --to-host --port 11434
sshell network check web-db.network.json --from web --to-ip 192.168.1.10 --port 80
```

Exit codes: `0` allow, `1` deny, `2` usage or manifest error. That makes `check`
usable as a regression test for your policy.

### Watch live traffic decisions

`sshell network up` always logs denials on stderr:

```text
[net] DENY connect db -> web:8080: no connection rule db -> web tcp/8080 on network(s) backend
[net] DENY lookup db -> example.com: external DNS blocked: db.egress is "none"
```

Add `--verbose` to log allowed connections and lookups too. That helps when you
are building an allowlist from scratch: start with `"egress": []`, run the
workload, and add one rule per denial you actually need.

### Change a running network

Edit the manifest, `validate` it, then stop (`Ctrl+C`) and run `up` again. VMs
are ephemeral, so state outside `mount` is discarded on restart. Policies are
compiled once at start-up; there is no live reload.

### Troubleshooting

| Symptom | Check |
| --- | --- |
| `nc: bad address 'db'` | The services share no network, or the name is misspelled. Run `validate` and look at `peers:` |
| `Connection refused` to a peer | Run `check --from A --to B --port N`. If it says ALLOW, the target is not listening yet (or listens only on another port) |
| Host can't reach a published port | `validate` shows `publish:`. The host port may be in use (`up` fails with EADDRINUSE). Use `hostPort: 0` to pick a free one |
| External API blocked with `egress: "internet"` | The name may resolve to a private or CGNAT address; use `--verbose` to see the address that was refused |
| `dns` rule matches but connect is refused | The app connected to an address it did not resolve itself (hard-coded IP or a different name). Add a `cidr` rule, or resolve the exact name |
| Warning on every `sshell` launch | Pass `--net`, `--net=local` or `--no-net`, or set `SSHELL_NO_NET_WARNING=1` |

## 4. SDK

```ts
import { NetworkGroup, parseNetworkConfig } from "sshell";

const config = parseNetworkConfig(await fs.readFile("sshell.network.json", "utf8"));
const group = await NetworkGroup.start(config, {
  log: console.error,
  onFlow: (f) => !f.allowed && console.warn("denied", f),
});
const web = group.get("web");
console.log(web.forwards[0].hostPort);
await web.session.exec("/bin/sh", ["-c", "nc -w 2 db 5432"]);
await group.stop();
```

`NetworkPolicy` (offline decisions) and `createManagedBackend` (one policy-enforcing
`NetBackend` per VM) are exported for custom orchestration.
