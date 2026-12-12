# Vesyx advanced features

This guide covers everything beyond the [README quick start](../README.md#-quick-start).
Each section explains a feature, then gives copy-paste scenarios you can run as-is.
All examples were validated against the current CLI on a 1 vCPU / 2 GiB guest.

## Contents

1. [How vesyx works](#1-how-vesyx-works)
2. [Shell options: mounts, networking, resources, environment](#2-shell-options)
3. [Scripting, CI and one-shot commands](#3-scripting-ci-and-one-shot-commands)
4. [Port forwarding: preview servers running in the VM](#4-port-forwarding)
5. [Presets: AI coding agents and toolchains](#5-presets-ai-coding-agents-and-toolchains)
6. [Preset layer caching and offline use](#6-preset-layer-caching-and-offline-use)
7. [Background VMs](#7-background-vms)
8. [Multi-VM private networks](#8-multi-vm-private-networks)
9. [Connect AI agents over MCP](#9-connect-ai-agents-over-mcp)
10. [Control server and HTTP API (`vesyx serve`)](#10-control-server-and-http-api)
11. [Demo desktop apps: Notes and Explorer](#11-demo-desktop-apps)
12. [Build your own sandboxed app (SDK)](#12-build-your-own-sandboxed-app)
13. [Reference: commands, flags, environment, files](#13-reference)
14. [Troubleshooting](#14-troubleshooting)
15. [Developing vesyx itself](#15-developing-vesyx-itself)

---

## 1. How Vesyx works

```text
Host (Node.js 24)                        Isolated Linux guest (unkernel / WebAssembly)
  vesyx CLI  ── raw TTY ───────────────▶  /bin/sh (or your command)
  OverlayFs   ── 9p ────────────────────▶  /work   reads: your folder, writes: memory
  Commit engine ◀── review on exit ──────  /tmp, /home/user, packages: volatile
```

- **Copy-on-Write `/work`.** Reads come from the mounted host folder; writes,
  renames and deletes are captured in an in-memory overlay. Nothing reaches the
  host until you commit.
- **The guest can read the mounted folder.** CoW protects your disk from writes,
  not from reads. Mount only what the workload needs, or use `--no-mount`.
- **Only `/work` is committable.** Installed packages, `/tmp` and home-directory
  changes disappear when the VM stops.
- **Overlay limit: 128 MiB.** Changed data in `/work` is capped at 128 MiB by
  default (separate from VM RAM). Write large scratch files to `/tmp`.
- **Conflict detection.** If a host file changes during the session, vesyx
  warns before committing.
- **Safe commits.** Paths are validated against traversal and symlink escapes;
  file replacements are atomic. A multi-file commit is not a rollback
  transaction, so keep important folders under version control.
- **The guest is Linux aarch64** on every host (Alpine/musl by default,
  Debian/glibc with `--distro debian`). Download arm64 builds of tools.

On exit, vesyx prints the change summary (`+` added, `~` modified, `-` deleted)
and asks `[y]es / [d]iff / [N]o`. Enter means no.

## 2. Shell options

### Mounts

| Mode | Flag | Behavior |
| --- | --- | --- |
| Current folder *(default)* | *(none)* | Mounts the current directory at `/work` (CoW) |
| Another folder | `--mount <path>` / `--workdir <path>` | Mounts `<path>` at `/work` (CoW) |
| Full isolation | `--no-mount` | Nothing from the host; starts in `/home/user` |

### Networking

| Mode | Flag | Guest can reach |
| --- | --- | --- |
| Full *(default)* | *(none)*, `--net`, `--net=full` | Internet, LAN, host loopback via `10.0.2.2` |
| Host loopback only | `--net=local` | Host `127.0.0.1` via `10.0.2.2` / `host.vesyx.local`; external IPs and DNS blocked |
| Offline | `--no-net`, `--net=none` | No network interface at all |

Full networking without an explicit `--net` prints a warning. Silence it with
`--net` or `VESYX_NO_NET_WARNING=1`. Demo apps and SDK sessions default to
offline instead. For per-VM allowlists, see [section 8](#8-multi-vm-private-networks).

### Distro, CPU and memory

```sh
vesyx --distro debian              # Debian 13 (default: alpine)
vesyx --cpus 4 --memory 3g         # 1–16 vCPUs (default 1), 64m–4g RAM (default 2048 MiB)
vesyx setup --distro debian        # optional: pre-download an image for offline use
```

### Environment variables

Nothing from your host environment enters the VM unless you ask:

```sh
vesyx --env DEBUG=1                # set a value
vesyx --env GITHUB_TOKEN           # explicitly forward this host variable
```

When forwarding a host variable by name, Vesyx fails if it is unset. For
secrets, use this form with the secret supplied to the host process by a
trusted secret manager or CI environment; the value is not part of Vesyx's
command-line arguments. Do not pass secret values as `--env KEY=VALUE`.
Forward only variables the guest command needs. Guest processes can read
forwarded values and may expose them in output, diffs, or files; `--dry-run`
and `--auto-discard` do not prevent a guest from printing a secret.

Presets may also forward their documented, preset-specific allowlist of API-key
variables
([section 5](#5-presets-ai-coding-agents-and-toolchains)).

### Scenarios

**Inspect an untrusted install script without risking your machine**

```sh
mkdir /tmp/try && cd /tmp/try
curl -fsSLo install.sh https://example.com/install.sh   # download on the host
vesyx --no-net -- sh -x ./install.sh                   # run it offline in the VM
# Answer "d" to see every file it tried to create or change, then Enter to discard.
```

**Fully isolated scratch Linux box (no files, no network)**

```sh
vesyx --no-mount --no-net
```

**Talk to a local database or Ollama on your host, but not the internet**

```sh
vesyx --net=local
# inside: curl http://host.vesyx.local:11434/api/tags
```

## 3. Scripting, CI and one-shot commands

Everything after `--` runs instead of `/bin/sh`. The guest command's exit code
becomes vesyx's exit code.

| Flag | Behavior on exit |
| --- | --- |
| *(none)*, interactive terminal | Summary, then `[y]es / [d]iff / [N]o` prompt |
| *(none)*, non-interactive stdin | Summary, then **discard** (`Non-interactive stdin; discarding changes.`) |
| `--dry-run` | Summary and full unified diff; never writes |
| `--auto-discard` | Exit immediately, discard silently |

### Scenarios

**Run a test suite offline and propagate the result to CI**

```sh
vesyx --no-net --auto-discard -- sh -c "cd /work && ./run-tests.sh"
echo "tests exited with $?"
```

**Generate a patch for review without touching the repo**

```sh
vesyx --no-net --dry-run -- sh -c "sed -i 's/foo/bar/g' src/*.txt" > proposed.diff
```

**Save results from automation.** Non-interactive runs never commit. Use a
[background VM](#7-background-vms) (`vm exec` then `vm commit`) or the
[control API](#10-control-server-and-http-api) to commit selected paths
programmatically after your own checks.

## 4. Port forwarding

`--forward host:guest` bridges host `127.0.0.1:<host>` to guest
`127.0.0.1:<guest>` over vsock. It works with `--no-net`, is repeatable, and
`0` picks a free host port (printed on stderr).

```sh
vesyx --preset python --forward 8080:8000 -- python3 -m http.server 8000 --bind 127.0.0.1
# open http://127.0.0.1:8080
```

Once the preset is [cached](#6-preset-layer-caching-and-offline-use), add
`--no-net` to serve the site with no guest egress at all. Forwarded ports are raw
TCP (WebSockets and dev-server HMR work) and are **not authenticated**.

## 5. Presets: AI coding agents and toolchains

`--preset <name>` picks a distro, installs tools in the VM, and forwards only that
preset's API-key variables. Combine presets with commas or repeated flags.
`vesyx presets` lists everything.

| Preset | Aliases | Installs | Distro | Forwarded host env |
| --- | --- | --- | --- | --- |
| `claude` | `claude-code`, `anthropic` | Claude Code, `git`, `curl` | alpine | `ANTHROPIC_API_KEY`, `CLAUDE_API_KEY`, `ANTHROPIC_BASE_URL` |
| `codex` | `openai-codex`, `openai` | `node`, `@openai/codex`, `git` | debian | `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_ORG_ID` |
| `copilot` | `github-copilot`, `gh-copilot`, `gh` | `gh`, `node`, `@github/copilot`, `git` | debian | `GITHUB_TOKEN`, `GH_TOKEN` |
| `antigravity` | `agy`, `google-antigravity`, `gemini`, `gemini-cli` | `node`, `@google/gemini-cli`, `git` | debian | `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION` |
| `opencode` | `open-code` | `opencode`, `git`, `curl` | alpine | `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY` |
| `powershell` | `pwsh`, `ps` | PowerShell 7 (starts `pwsh`) | debian | — |
| `node` | `nodejs`, `js`, `ts`, `typescript` | `nodejs`, `npm`, `git`, `curl` | alpine | `NPM_TOKEN` |
| `python` | `py`, `python3`, `uv` | `python3`, `pip`, `uv`, `git`, `curl` | alpine | — |
| `dev` | `devtools`, `tools` | `git`, `curl`, `jq`, `ripgrep`, `vim`, `nano`, `python3`, `nodejs` | alpine | — |

Explicit `--distro`, `--net`, `--mount` or `--no-mount` always override preset
defaults. Installing a preset the first time needs guest networking.

### Scenarios

**Let an AI coding agent loose on a repo, then review everything it did**

```sh
cd ~/projects/my-repo
vesyx --preset claude          # or codex, copilot, antigravity, opencode
# run the agent, let it edit freely, exit
# press "d" to read the full diff, then "y" to keep or Enter to throw it all away
```

**Polyglot environment in one VM**

```sh
vesyx --preset node,python --env MY_FLAG=1
```

**Keep the agent running after you close the terminal** — combine with
[background VMs](#7-background-vms): `vesyx -d --name agent --preset claude`.

## 6. Preset layer caching and offline use

Preset installs are cached as content-addressed ext4 layers under
`~/.cache/vesyx/layers/` (separate per distro). Common steps such as
`git/curl` and Node.js are shared between presets. Later launches attach the
cached layer read-only with an in-memory overlay, so they start instantly, can run
concurrently, and work offline. Layers are built in a separate builder VM with no
host mount and no API keys. A layer is cached only after its setup step succeeds.
Agent installs also verify that the CLI runs (for example `codex --version`), so a
broken install is reported immediately and retried on the next launch rather than
cached.

```sh
vesyx cache list                       # layers and disk usage per distro
vesyx cache list --distro debian
vesyx cache clear                      # delete every layer
vesyx cache clear --distro alpine
vesyx --preset claude --rebuild-cache  # pull the latest tool versions
vesyx --preset claude --no-cache       # install fresh in RAM, don't read/write cache
```

### Scenario: prepare a laptop for offline work

```sh
vesyx setup && vesyx setup --distro debian         # base images
vesyx --preset python --auto-discard -- true         # build python layers (online)
vesyx --preset codex  --auto-discard -- true         # build codex layers (online)
# later, on a plane:
vesyx --preset python --no-net
```

Base images live in `~/.cache/unkernel/` (or `$XDG_CACHE_HOME/unkernel`). Layers
are sparse files, so `cache list` reports real disk usage, which may be far less
than their apparent size.

## 7. Background VMs

Managed instances keep running after the terminal closes and keep their console,
so you can detach and reattach to the **same** shell.

```sh
vesyx -d --name dev --preset node     # start detached (prints the name)
vesyx vm start --no-mount             # detached with a generated vm-<id> name
vesyx --name scratch                  # start managed and attach immediately
vesyx vm list                         # name, state, distro, mount
vesyx vm status dev                   # JSON: resources, network, forwards, pending changes
vesyx vm attach dev                   # reconnect; Ctrl+] detaches without stopping
vesyx vm exec dev -- node --version   # run a separate command; returns its exit code
vesyx vm logs dev                     # replay the last 256 KiB of console output
vesyx vm diff dev                     # JSON summary + unified diff of mounted changes
vesyx vm commit dev                   # save mounted changes to the host
vesyx vm stop dev                     # refuses while changes are pending
vesyx vm stop dev --discard           # stop and throw changes away
vesyx vm rm dev                       # delete a stopped/failed record
```

`vm start` and `-d` accept the same distro, preset, `--env`, CPU, memory, mount,
networking, cache and `--forward` flags as a normal shell.

**Rules worth knowing**

- Names: 1–63 lowercase letters, digits, `_` or `-`, starting with a letter or
  digit. Names are never silently reused; `vm rm` frees them.
- One console client at a time; a second `attach` is refused.
- Exiting the guest shell ends the console, not the VM. `exec`, `diff`,
  `commit` and `stop` keep working; start a new instance for a new shell.
- `vm exec` runs with the instance's launch environment, not variables you
  exported in the interactive shell.
- **Running is not saved.** Stopping, a crash, logout or reboot loses guest RAM
  and uncommitted changes. There is no snapshot or auto-restart.
- Records live in `~/.vesyx/instances/<name>/` (override with
  `VESYX_INSTANCE_DIR`), with owner-only permissions. Console replay is kept in
  memory only but may contain secrets shown on screen.

### Scenarios

**Long-running dev server you can check on later**

```sh
vesyx -d --name web --preset node --forward 3000:3000
vesyx vm exec web -- sh -c "cd /work && npm ci && (nohup npm run dev >/tmp/dev.log 2>&1 &)"
open http://127.0.0.1:3000                 # or xdg-open / start
vesyx vm exec web -- tail -n 20 /tmp/dev.log
```

**Agent works in the background; you review and commit at the end**

```sh
vesyx -d --name agent --preset claude
vesyx vm attach agent       # start the agent, then press Ctrl+] to detach
# ...later...
vesyx vm diff agent         # read what it changed
vesyx vm commit agent       # keep it (or: vesyx vm stop agent --discard)
vesyx vm stop agent && vesyx vm rm agent
```

**Scripted pipeline that saves only after checks pass**

```sh
vesyx vm start --name job --no-net
vesyx vm exec job -- sh -c "cd /work && ./generate.sh"
if vesyx vm exec job -- sh -c "cd /work && ./verify.sh"; then
  vesyx vm commit job
  vesyx vm stop job
else
  vesyx vm stop job --discard
fi
vesyx vm rm job
```

The full lifecycle and security design is in [BACKGROUND_VMS.md](../BACKGROUND_VMS.md).

## 8. Multi-VM private networks

`vesyx network` boots several VMs from one JSON manifest, places them on named
private networks, and enforces directional connection rules, per-VM
ingress/egress allowlists (by service, host port, CIDR or exact DNS name) and
explicit host publishing.

```sh
vesyx network validate examples/networks/web-db.network.json      # boots nothing
vesyx network check examples/networks/web-db.network.json --from db --to web --port 8080
# DENY: no connection rule db -> web tcp/8080 on network(s) backend   (exit 1)
vesyx network up examples/networks/web-db.network.json
curl http://127.0.0.1:8080/        # web says: hello-from-db
```

Ready-made manifests in [`examples/networks/`](../examples/networks/):

| Manifest | Scenario |
| --- | --- |
| [`shared.network.json`](../examples/networks/shared.network.json) | Two VMs that can reach each other on any port |
| [`web-db.network.json`](../examples/networks/web-db.network.json) | Web tier published to the host; database reachable only from web, with no egress |
| [`allowlist.network.json`](../examples/networks/allowlist.network.json) | Agent VM restricted to `api.github.com:443`, `registry.npmjs.org:443` and a host port |

`check` exits `0` (allow), `1` (deny) or `2` (error), so you can use it as a
policy regression test in CI. The [networking guide](networking-guide.md) has the
complete manifest reference, decision rules and troubleshooting; the
[networking design](networking-design.md) covers internals and the threat model.

## 9. Connect AI agents over MCP

vesyx is an MCP server. External clients (Claude Desktop, Cursor, Codex,
Antigravity and others) can run commands and edit files inside a VM, with all
writes held in the CoW overlay.

### Attach to a running app or `serve` session

Every running Notes, Explorer or `vesyx serve` session registers itself in
`~/.vesyx/session.json` (owner-only). Add to your MCP client:

```json
{
  "mcpServers": {
    "vesyx": { "command": "vesyx", "args": ["mcp", "--attach"] }
  }
}
```

The agent's edits appear live in the app and wait for your review.

### Give the agent its own ephemeral VM

```json
{
  "mcpServers": {
    "vesyx": {
      "command": "vesyx",
      "args": ["mcp", "--standalone", "--no-net", "--mount", "/path/to/project"]
    }
  }
}
```

Add `--preset <name>` for tools, or drop `--no-net` if the agent's commands need
the internet. Uncommitted changes are discarded when the client stops the server.
Plain `vesyx mcp` attaches to a live session if one exists, otherwise starts a
standalone VM. `vesyx mcp --print-config` prints JSON for your current setup.
GUI clients may not inherit your shell's `PATH`; use the absolute path of
`vesyx` (`which vesyx`) if the client can't find it.

### Tools

| Tool | Purpose |
| --- | --- |
| `sandbox_exec` | Run `/bin/sh -c <command>` (default cwd `/work`) |
| `sandbox_list_files`, `sandbox_read_file`, `sandbox_write_file` | Browse and edit `/work` |
| `sandbox_status` | Distro, network, workdir, overlay usage |
| `sandbox_changes`, `sandbox_diff` | Pending changes and unified diffs |
| `sandbox_commit` | Write all or selected paths to the host |
| `sandbox_reset` | Discard one path or everything |

> **Trust:** an MCP client can call `sandbox_commit` without asking you. There
> is no read-only scope. Connect only clients you trust, or review diffs
> yourself and ask the agent not to commit.

## 10. Control server and HTTP API

`vesyx serve` keeps a warm VM and exposes an authenticated HTTP API plus MCP on
`127.0.0.1`. Use it from editors, scripts or native apps.

```sh
vesyx serve --no-net --mount ./project --port 4400
# prints API URL, MCP URL and a Token. Ctrl+C stops it.
```

Send `Authorization: Bearer <token>` on every request (requests without it get
`401`). Commit and diff paths are relative to `/work`, e.g. `docs/a.md`.

```sh
TOKEN=...   # from serve output
H="Authorization: Bearer $TOKEN"; U=http://127.0.0.1:4400/__vesyx

curl -s -H "$H" $U/status
curl -s -H "$H" -H 'content-type: application/json' \
  -d '{"shell":"echo hi > a.txt && cat a.txt"}' $U/exec
# {"stdout":"hi\n","stderr":"","exitCode":0,"signal":null}
curl -s -H "$H" $U/changes
curl -s -H "$H" "$U/diff?path=a.txt"
curl -s -H "$H" -H 'content-type: application/json' -d '{"paths":["a.txt"]}' $U/commit
curl -s -H "$H" -H 'content-type: application/json' -d '{"path":"draft.txt"}' $U/discard
```

| Method and path | Body / result |
| --- | --- |
| `GET /status` | Distro, CPUs, memory, network, workdir, overlay stats, forwards, change count |
| `GET /changes` | `{ workdir, mounted, stats, conflicts, changes[] }` |
| `GET /diff[?path=]` | `{ summary, diff, count }` |
| `POST /exec` | `{ "shell": "..." }` or `{ "cmd": "/bin/ls", "args": ["-la"], "cwd": "/work" }` → `{ stdout, stderr, exitCode, signal }` |
| `POST /commit` | `{ "paths": [...] }` or `{}` for all; `409` on host conflict, `403` on unsafe path |
| `POST /discard` | `{ "path": "..." }` or `{}` for all |
| `GET /events` | Server-Sent Events: `ready`, `fs-change` |
| `POST /mcp`, `GET /mcp-config` | Streamable HTTP MCP endpoint and client config |
| `POST /pick-folder`, `POST /switch-workdir` | Native folder picker; hot-swap `/work` (`409` while dirty) |

All paths are under `/__vesyx/`. HTTP `200` from `/exec` still requires
checking `exitCode`. Full contracts are in the
[developer guide](developer-guide.md#control-api-contracts).

## 11. Demo desktop apps

Two optional demos show native-feeling desktop apps whose backend runs inside an
offline VM. Installing them is never required.

| | Vesyx Notes | Vesyx Explorer |
| --- | --- | --- |
| Run in a folder | `vesyx notes [--workdir ./docs]` | `vesyx explorer [--workdir ./files]` |
| Browser / PWA mode | `vesyx notes --browser` | `vesyx explorer --browser` |
| Default demo folder | `vesyx notes --desktop` (`~/Documents/Vesyx Notes`) | `vesyx explorer --desktop` (`~/Documents/Vesyx Explorer`) |
| Install launcher | `vesyx app notes install` | `vesyx app explorer install` |
| Uninstall launcher | `vesyx app notes uninstall` | `vesyx app explorer uninstall` |
| Preferred port | 4321 | 4322 |

Launchers: a macOS `.app` in `~/Applications` (`--system` for `/Applications`),
Windows Start Menu and Desktop shortcuts (`--no-desktop-shortcut` to skip the
latter), or a Linux `.desktop` entry. Uninstall removes only the launcher.

- **Notes:** Markdown editor with live preview, Linux `grep` search, a shell
  panel and an **Agent (MCP)** button. **Save to Disk**
  (`Cmd/Ctrl+Shift+S`) or the **N uncommitted** pill opens diff review with
  selective commit and revert.
- **Explorer:** browse, create, rename, move and delete files and folders;
  edit UTF-8 text; view PNG/JPEG/GIF/WebP/BMP. Binary files, files over 5 MiB
  and symlink targets are not opened. Changes stay in memory until
  **Save to Disk** or **Commit Selected**.

Both stay offline unless you pass a `--net` mode, and both serve MCP for
[agents](#9-connect-ai-agents-over-mcp). Other flags: `--port`, `--no-open`,
`--distro`, `--cpus`, `--memory`.

## 12. Build your own sandboxed app

vesyx is also a TypeScript SDK (`npm install vesyx`). The host
owns the window and the save decision; the app's backend runs in the guest.

```text
Host process (Node 24 + vesyx SDK)
  native window / browser ─▶ control server 127.0.0.1:<port>
                               ├─ /*          → proxied over vsock to the guest app
                               └─ /__vesyx/* → host-only diff, commit, folder, MCP
Isolated guest (offline by default)
  /app   read-only bundle with your backend and UI
  /work  CoW view of the user's folder
```

Key exports: `SandboxSession`, `OverlayFs`, `commitOverlay`,
`formatChangesDiff`, `startControlServer`, `openNativeAppWindow`,
`installDesktopApp`, `NetworkGroup`, `parseNetworkConfig`.

| You want to | Start with |
| --- | --- |
| Run a job and commit only approved paths | [Developer guide: automated processes](developer-guide.md#run-automated-processes) |
| Serve an offline web UI from the guest | [Developer guide: host a web application](developer-guide.md#host-a-web-application) |
| Build a notepad or file explorer | [Developer guide: native-feeling app](developer-guide.md#build-a-native-feeling-app) and [`src/apps/notes/`](../src/apps/notes/) |
| Add review/save/discard UI | [Developer guide: review and save](developer-guide.md#implement-review-save-discard-and-folder-switching) |
| Ship a desktop icon | [Developer guide: package and install](developer-guide.md#package-and-install-your-app) |
| Orchestrate VM networks in code | [Networking guide: SDK](networking-guide.md#4-sdk) |

Read the [trust boundaries](developer-guide.md#understand-the-boundaries) before
exposing control capabilities: host code is not sandboxed, and the app's web UI
holds the authority to commit.

## 13. Reference

The CLI is available as `vesyx` or `ves`. Integrations use `VESYX_*` environment
variables, `~/.vesyx/` session state, and `/__vesyx/` control endpoints. Reinstall
desktop launchers after upgrading from a previously branded installation.
Existing state and preset caches are not automatically migrated.

### Commands

| Command | Purpose |
| --- | --- |
| `vesyx [options] [-- cmd...]` | Ephemeral shell or command with commit review |
| `vesyx setup [--distro d]` | Optional: pre-download a Linux image |
| `vesyx presets` / `--list-presets` | List presets |
| `vesyx cache list\|clear [--distro d]` | Inspect or clear preset layers |
| `vesyx -d`, `vesyx --name n`, `vesyx vm ...` | [Background VMs](#7-background-vms) |
| `vesyx network validate\|check\|up [file]` | [Private networks](#8-multi-vm-private-networks) (`vesyx network --help`) |
| `vesyx serve` | [Control server](#10-control-server-and-http-api) |
| `vesyx mcp [--attach\|--standalone\|--print-config\|--url u --token t]` | [MCP](#9-connect-ai-agents-over-mcp) |
| `vesyx notes`, `vesyx explorer`, `vesyx app <name> [install\|uninstall]` | [Demo apps](#11-demo-desktop-apps) |

Run `vesyx --help` for every flag.

### Environment variables

| Variable | Effect |
| --- | --- |
| `VESYX_NO_NET_WARNING=1` | Hide the full-networking warning |
| `VESYX_CACHE_DIR` | Root for preset layers (`$VESYX_CACHE_DIR/layers`) |
| `VESYX_LAYER_CACHE_DIR` | Exact preset layer directory (wins over `VESYX_CACHE_DIR`) |
| `VESYX_INSTANCE_DIR` | Background VM registry (default `~/.vesyx/instances`) |
| `VESYX_PWSH_VERSION` | PowerShell version installed by the `powershell` preset |
| `XDG_CACHE_HOME` | Base image cache location (`$XDG_CACHE_HOME/unkernel`) |

### Files

| Path | Contents |
| --- | --- |
| `~/.cache/unkernel/` | Downloaded Linux images |
| `~/.cache/vesyx/layers/<version>/<distro>/` | Preset layers |
| `~/.vesyx/instances/<name>/` | Background VM records and startup logs |
| `~/.vesyx/session.json` | Live app/`serve` MCP discovery (contains a token) |

### Exit codes

The shell returns the guest command's exit code, or `1` for sandbox, mount or
commit failures. `network check` returns `0` allow, `1` deny, `2` error.

## 14. Troubleshooting

| Symptom | Fix |
| --- | --- |
| First launch fails offline | Images download once with host internet: run `vesyx setup` while online |
| Preset fails with `--no-net` | Build the layer online first; see [section 6](#6-preset-layer-caching-and-offline-use) |
| `exec codex: No such file or directory` (or another agent missing) after a preset loads | A layer cached by an older vesyx version may contain a broken install. Run once with `--rebuild-cache` (e.g. `vesyx --preset codex --rebuild-cache`); current versions verify the CLI before caching |
| `Preset "…" failed building layer … during "…"` | The setup step failed (often a network or package mirror problem) and nothing was cached. Check `--net`, then retry |
| `Non-interactive stdin; discarding changes.` | Expected in scripts; see [section 3](#3-scripting-ci-and-one-shot-commands) |
| Network warning on every launch | Pass `--net`, `--net=local` or `--no-net`, or set `VESYX_NO_NET_WARNING=1` |
| `exec format error` on a downloaded binary | The guest is Linux aarch64; use arm64 builds |
| Writes in `/work` stop around 128 MiB | Overlay limit; put large scratch data in `/tmp` |
| `vm stop` refuses | Pending changes: `vm commit`, or `vm stop <name> --discard` |
| `vm attach` refused | Another client is attached, or the console already exited (use `vm exec`) |
| Instance shows `unreachable` / `failed` | See `~/.vesyx/instances/<name>/supervisor.log`; then `vm rm` and start again |
| MCP client can't find `vesyx` | Use the absolute path from `which vesyx` |
| MCP attaches to the wrong session | Only the latest Notes/Explorer/`serve` session is discoverable; use `--url` and `--token` |
| `401` from the control API | Send the current `Authorization: Bearer <token>` |
| `EADDRINUSE` | Choose another `--port`/`--forward` host port, or use `0` for a free one |
| Cache using lots of disk | `vesyx cache list`, then `vesyx cache clear [--distro d]` |

## 15. Developing Vesyx itself

```sh
git clone https://github.com/rwrife/vesyx.git
cd vesyx
npm ci
npm run typecheck
npm run compile        # commit regenerated dist/ with source changes (CI checks it)
npm test               # unit + live VM integration tests
npm run test:package   # pack, install, and exercise both CLI aliases and the SDK
npm link               # use your checkout as the global `vesyx`
npm run sea:blob       # bundle + Node single-executable blob
```

Pin a reviewed npm release with `npm install -g vesyx@<version>`.
Tests run one worker at a time; guest VMs default to 1 CPU and 2 GiB RAM.
The resource-allocation test explicitly overrides those defaults to verify
CPU and memory flags. The Windows layer-cache integration test allows three
minutes for NTFS disk-image copies without increasing guest RAM.

### Publishing a release

The package and source repository are both named `vesyx`. `npm pack` rebuilds
`dist/` before packaging, and `npm run test:package` checks an isolated install,
both CLI aliases, SDK declarations, and an offline guest VM.

Before the first release, an npm maintainer must authenticate and publish the
initial package from this checkout with `npm publish --access public` (requires
permission to create `vesyx` and any required npm 2FA). Alternatively, configure
the repository's `NPM_TOKEN` Actions secret with a granular npm token authorized
to publish the package and bypass 2FA.

Once the package exists, configure its npm **Trusted Publisher** for GitHub
Actions: owner `rwrife`, repository `vesyx`, workflow `release.yml`, and no
environment. Enable the trusted publisher's **npm publish** allowed action.
Node.js 24 supplies the npm version needed for trusted publishing.
With that configured, subsequent releases use OIDC and need no long-lived
`NPM_TOKEN`; remove the bootstrap token secret if one was used.

Run `npm run typecheck && npm test && npm run test:package` and commit the
regenerated `dist/`. Use `npm version patch` (or `minor` / `major`) to update
`package.json` and `package-lock.json` together and create a version commit and
matching `vX.Y.Z` tag, then push the commit and tag. For the initial `0.1.0`
release, create the matching `v0.1.0` tag instead of bumping an unpublished version.
[`release.yml`](../.github/workflows/release.yml) rejects mismatched tags, checks
the package and builds standalone binaries on macOS, Linux and Windows before
publishing `vesyx` to npm with provenance. It also creates a GitHub Release with
macOS arm64, Linux x64 and Windows x64 binaries and `SHA256SUMS.txt`.
Do not push a tag for a version already published to npm.

The original architecture plan is in [BUILD_PLAN.md](../BUILD_PLAN.md).
