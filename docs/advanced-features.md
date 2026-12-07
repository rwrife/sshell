# sshell advanced features

This guide covers everything beyond the [README quick start](../README.md#-quick-start).
Each section explains a feature, then gives copy-paste scenarios you can run as-is.
All examples were validated against the current CLI on a 1 vCPU / 2 GiB guest.

## Contents

1. [How sshell works](#1-how-sshell-works)
2. [Shell options: mounts, networking, resources, environment](#2-shell-options)
3. [Scripting, CI and one-shot commands](#3-scripting-ci-and-one-shot-commands)
4. [Port forwarding: preview servers running in the VM](#4-port-forwarding)
5. [Presets: AI coding agents and toolchains](#5-presets-ai-coding-agents-and-toolchains)
6. [Preset layer caching and offline use](#6-preset-layer-caching-and-offline-use)
7. [Background VMs](#7-background-vms)
8. [Multi-VM private networks](#8-multi-vm-private-networks)
9. [Connect AI agents over MCP](#9-connect-ai-agents-over-mcp)
10. [Control server and HTTP API (`sshell serve`)](#10-control-server-and-http-api)
11. [Demo desktop apps: Notes and Explorer](#11-demo-desktop-apps)
12. [Build your own sandboxed app (SDK)](#12-build-your-own-sandboxed-app)
13. [Reference: commands, flags, environment, files](#13-reference)
14. [Troubleshooting](#14-troubleshooting)
15. [Developing sshell itself](#15-developing-sshell-itself)

---

## 1. How sshell works

```text
Host (Node.js 24)                        Isolated Linux guest (unkernel / WebAssembly)
  sshell CLI  ── raw TTY ───────────────▶  /bin/sh (or your command)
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
- **Conflict detection.** If a host file changes during the session, sshell
  warns before committing.
- **Safe commits.** Paths are validated against traversal and symlink escapes;
  file replacements are atomic. A multi-file commit is not a rollback
  transaction, so keep important folders under version control.
- **The guest is Linux aarch64** on every host (Alpine/musl by default,
  Debian/glibc with `--distro debian`). Download arm64 builds of tools.

On exit, sshell prints the change summary (`+` added, `~` modified, `-` deleted)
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
| Host loopback only | `--net=local` | Host `127.0.0.1` via `10.0.2.2` / `host.sshell.local`; external IPs and DNS blocked |
| Offline | `--no-net`, `--net=none` | No network interface at all |

Full networking without an explicit `--net` prints a warning. Silence it with
`--net` or `SSHELL_NO_NET_WARNING=1`. Demo apps and SDK sessions default to
offline instead. For per-VM allowlists, see [section 8](#8-multi-vm-private-networks).

### Distro, CPU and memory

```sh
sshell --distro debian              # Debian 13 (default: alpine)
sshell --cpus 4 --memory 3g         # 1–16 vCPUs (default 1), 64m–4g RAM (default 2048 MiB)
sshell setup --distro debian        # optional: pre-download an image for offline use
```

### Environment variables

Nothing from your host environment enters the VM unless you ask:

```sh
sshell --env DEBUG=1                # set a value
sshell --env GITHUB_TOKEN           # forward the host's current value
```

Presets forward a small allowlist of API-key variables
([section 5](#5-presets-ai-coding-agents-and-toolchains)).

### Scenarios

**Inspect an untrusted install script without risking your machine**

```sh
mkdir /tmp/try && cd /tmp/try
curl -fsSLo install.sh https://example.com/install.sh   # download on the host
sshell --no-net -- sh -x ./install.sh                   # run it offline in the VM
# Answer "d" to see every file it tried to create or change, then Enter to discard.
```

**Fully isolated scratch Linux box (no files, no network)**

```sh
sshell --no-mount --no-net
```

**Talk to a local database or Ollama on your host, but not the internet**

```sh
sshell --net=local
# inside: curl http://host.sshell.local:11434/api/tags
```

## 3. Scripting, CI and one-shot commands

Everything after `--` runs instead of `/bin/sh`. The guest command's exit code
becomes sshell's exit code.

| Flag | Behavior on exit |
| --- | --- |
| *(none)*, interactive terminal | Summary, then `[y]es / [d]iff / [N]o` prompt |
| *(none)*, non-interactive stdin | Summary, then **discard** (`Non-interactive stdin; discarding changes.`) |
| `--dry-run` | Summary and full unified diff; never writes |
| `--auto-discard` | Exit immediately, discard silently |

### Scenarios

**Run a test suite offline and propagate the result to CI**

```sh
sshell --no-net --auto-discard -- sh -c "cd /work && ./run-tests.sh"
echo "tests exited with $?"
```

**Generate a patch for review without touching the repo**

```sh
sshell --no-net --dry-run -- sh -c "sed -i 's/foo/bar/g' src/*.txt" > proposed.diff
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
sshell --preset python --forward 8080:8000 -- python3 -m http.server 8000 --bind 127.0.0.1
# open http://127.0.0.1:8080
```

Once the preset is [cached](#6-preset-layer-caching-and-offline-use), add
`--no-net` to serve the site with no guest egress at all. Forwarded ports are raw
TCP (WebSockets and dev-server HMR work) and are **not authenticated**.

## 5. Presets: AI coding agents and toolchains

`--preset <name>` picks a distro, installs tools in the VM, and forwards only that
preset's API-key variables. Combine presets with commas or repeated flags.
`sshell presets` lists everything.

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
sshell --preset claude          # or codex, copilot, antigravity, opencode
# run the agent, let it edit freely, exit
# press "d" to read the full diff, then "y" to keep or Enter to throw it all away
```

**Polyglot environment in one VM**

```sh
sshell --preset node,python --env MY_FLAG=1
```

**Keep the agent running after you close the terminal** — combine with
[background VMs](#7-background-vms): `sshell -d --name agent --preset claude`.

## 6. Preset layer caching and offline use

Preset installs are cached as content-addressed ext4 layers under
`~/.cache/sshell/layers/` (separate per distro). Common steps such as
`git/curl` and Node.js are shared between presets. Later launches attach the
cached layer read-only with an in-memory overlay, so they start instantly, can run
concurrently, and work offline. Layers are built in a separate builder VM with no
host mount and no API keys. A layer is cached only after its setup step succeeds.
Agent installs also verify that the CLI runs (for example `codex --version`), so a
broken install is reported immediately and retried on the next launch rather than
cached.

```sh
sshell cache list                       # layers and disk usage per distro
sshell cache list --distro debian
sshell cache clear                      # delete every layer
sshell cache clear --distro alpine
sshell --preset claude --rebuild-cache  # pull the latest tool versions
sshell --preset claude --no-cache       # install fresh in RAM, don't read/write cache
```

### Scenario: prepare a laptop for offline work

```sh
sshell setup && sshell setup --distro debian         # base images
sshell --preset python --auto-discard -- true         # build python layers (online)
sshell --preset codex  --auto-discard -- true         # build codex layers (online)
# later, on a plane:
sshell --preset python --no-net
```

Base images live in `~/.cache/unkernel/` (or `$XDG_CACHE_HOME/unkernel`). Layers
are sparse files, so `cache list` reports real disk usage, which may be far less
than their apparent size.

## 7. Background VMs

Managed instances keep running after the terminal closes and keep their console,
so you can detach and reattach to the **same** shell.

```sh
sshell -d --name dev --preset node     # start detached (prints the name)
sshell vm start --no-mount             # detached with a generated vm-<id> name
sshell --name scratch                  # start managed and attach immediately
sshell vm list                         # name, state, distro, mount
sshell vm status dev                   # JSON: resources, network, forwards, pending changes
sshell vm attach dev                   # reconnect; Ctrl+] detaches without stopping
sshell vm exec dev -- node --version   # run a separate command; returns its exit code
sshell vm logs dev                     # replay the last 256 KiB of console output
sshell vm diff dev                     # JSON summary + unified diff of mounted changes
sshell vm commit dev                   # save mounted changes to the host
sshell vm stop dev                     # refuses while changes are pending
sshell vm stop dev --discard           # stop and throw changes away
sshell vm rm dev                       # delete a stopped/failed record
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
- Records live in `~/.sshell/instances/<name>/` (override with
  `SSHELL_INSTANCE_DIR`), with owner-only permissions. Console replay is kept in
  memory only but may contain secrets shown on screen.

### Scenarios

**Long-running dev server you can check on later**

```sh
sshell -d --name web --preset node --forward 3000:3000
sshell vm exec web -- sh -c "cd /work && npm ci && (nohup npm run dev >/tmp/dev.log 2>&1 &)"
open http://127.0.0.1:3000                 # or xdg-open / start
sshell vm exec web -- tail -n 20 /tmp/dev.log
```

**Agent works in the background; you review and commit at the end**

```sh
sshell -d --name agent --preset claude
sshell vm attach agent       # start the agent, then press Ctrl+] to detach
# ...later...
sshell vm diff agent         # read what it changed
sshell vm commit agent       # keep it (or: sshell vm stop agent --discard)
sshell vm stop agent && sshell vm rm agent
```

**Scripted pipeline that saves only after checks pass**

```sh
sshell vm start --name job --no-net
sshell vm exec job -- sh -c "cd /work && ./generate.sh"
if sshell vm exec job -- sh -c "cd /work && ./verify.sh"; then
  sshell vm commit job
  sshell vm stop job
else
  sshell vm stop job --discard
fi
sshell vm rm job
```

The full lifecycle and security design is in [BACKGROUND_VMS.md](../BACKGROUND_VMS.md).

## 8. Multi-VM private networks

`sshell network` boots several VMs from one JSON manifest, places them on named
private networks, and enforces directional connection rules, per-VM
ingress/egress allowlists (by service, host port, CIDR or exact DNS name) and
explicit host publishing.

```sh
sshell network validate examples/networks/web-db.network.json      # boots nothing
sshell network check examples/networks/web-db.network.json --from db --to web --port 8080
# DENY: no connection rule db -> web tcp/8080 on network(s) backend   (exit 1)
sshell network up examples/networks/web-db.network.json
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

sshell is an MCP server. External clients (Claude Desktop, Cursor, Codex,
Antigravity and others) can run commands and edit files inside a VM, with all
writes held in the CoW overlay.

### Attach to a running app or `serve` session

Every running Notes, Explorer or `sshell serve` session registers itself in
`~/.sshell/session.json` (owner-only). Add to your MCP client:

```json
{
  "mcpServers": {
    "sshell": { "command": "sshell", "args": ["mcp", "--attach"] }
  }
}
```

The agent's edits appear live in the app and wait for your review.

### Give the agent its own ephemeral VM

```json
{
  "mcpServers": {
    "sshell": {
      "command": "sshell",
      "args": ["mcp", "--standalone", "--no-net", "--mount", "/path/to/project"]
    }
  }
}
```

Add `--preset <name>` for tools, or drop `--no-net` if the agent's commands need
the internet. Uncommitted changes are discarded when the client stops the server.
Plain `sshell mcp` attaches to a live session if one exists, otherwise starts a
standalone VM. `sshell mcp --print-config` prints JSON for your current setup.
GUI clients may not inherit your shell's `PATH`; use the absolute path of
`sshell` (`which sshell`) if the client can't find it.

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

`sshell serve` keeps a warm VM and exposes an authenticated HTTP API plus MCP on
`127.0.0.1`. Use it from editors, scripts or native apps.

```sh
sshell serve --no-net --mount ./project --port 4400
# prints API URL, MCP URL and a Token. Ctrl+C stops it.
```

Send `Authorization: Bearer <token>` on every request (requests without it get
`401`). Commit and diff paths are relative to `/work`, e.g. `docs/a.md`.

```sh
TOKEN=...   # from serve output
H="Authorization: Bearer $TOKEN"; U=http://127.0.0.1:4400/__sshell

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

All paths are under `/__sshell/`. HTTP `200` from `/exec` still requires
checking `exitCode`. Full contracts are in the
[developer guide](developer-guide.md#control-api-contracts).

## 11. Demo desktop apps

Two optional demos show native-feeling desktop apps whose backend runs inside an
offline VM. Installing them is never required.

| | SShell Notes | SShell Explorer |
| --- | --- | --- |
| Run in a folder | `sshell notes [--workdir ./docs]` | `sshell explorer [--workdir ./files]` |
| Browser / PWA mode | `sshell notes --browser` | `sshell explorer --browser` |
| Default demo folder | `sshell notes --desktop` (`~/Documents/SShell Notes`) | `sshell explorer --desktop` (`~/Documents/SShell Explorer`) |
| Install launcher | `sshell app notes install` | `sshell app explorer install` |
| Uninstall launcher | `sshell app notes uninstall` | `sshell app explorer uninstall` |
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

sshell is also a TypeScript SDK (`npm install github:rwrife/sshell`). The host
owns the window and the save decision; the app's backend runs in the guest.

```text
Host process (Node 24 + sshell SDK)
  native window / browser ─▶ control server 127.0.0.1:<port>
                               ├─ /*          → proxied over vsock to the guest app
                               └─ /__sshell/* → host-only diff, commit, folder, MCP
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

### Commands

| Command | Purpose |
| --- | --- |
| `sshell [options] [-- cmd...]` | Ephemeral shell or command with commit review |
| `sshell setup [--distro d]` | Optional: pre-download a Linux image |
| `sshell presets` / `--list-presets` | List presets |
| `sshell cache list\|clear [--distro d]` | Inspect or clear preset layers |
| `sshell -d`, `sshell --name n`, `sshell vm ...` | [Background VMs](#7-background-vms) |
| `sshell network validate\|check\|up [file]` | [Private networks](#8-multi-vm-private-networks) (`sshell network --help`) |
| `sshell serve` | [Control server](#10-control-server-and-http-api) |
| `sshell mcp [--attach\|--standalone\|--print-config\|--url u --token t]` | [MCP](#9-connect-ai-agents-over-mcp) |
| `sshell notes`, `sshell explorer`, `sshell app <name> [install\|uninstall]` | [Demo apps](#11-demo-desktop-apps) |

Run `sshell --help` for every flag.

### Environment variables

| Variable | Effect |
| --- | --- |
| `SSHELL_NO_NET_WARNING=1` | Hide the full-networking warning |
| `SSHELL_CACHE_DIR` | Root for preset layers (`$SSHELL_CACHE_DIR/layers`) |
| `SSHELL_LAYER_CACHE_DIR` | Exact preset layer directory (wins over `SSHELL_CACHE_DIR`) |
| `SSHELL_INSTANCE_DIR` | Background VM registry (default `~/.sshell/instances`) |
| `SSHELL_PWSH_VERSION` | PowerShell version installed by the `powershell` preset |
| `XDG_CACHE_HOME` | Base image cache location (`$XDG_CACHE_HOME/unkernel`) |

### Files

| Path | Contents |
| --- | --- |
| `~/.cache/unkernel/` | Downloaded Linux images |
| `~/.cache/sshell/layers/<version>/<distro>/` | Preset layers |
| `~/.sshell/instances/<name>/` | Background VM records and startup logs |
| `~/.sshell/session.json` | Live app/`serve` MCP discovery (contains a token) |

### Exit codes

The shell returns the guest command's exit code, or `1` for sandbox, mount or
commit failures. `network check` returns `0` allow, `1` deny, `2` error.

## 14. Troubleshooting

| Symptom | Fix |
| --- | --- |
| First launch fails offline | Images download once with host internet: run `sshell setup` while online |
| Preset fails with `--no-net` | Build the layer online first; see [section 6](#6-preset-layer-caching-and-offline-use) |
| `exec codex: No such file or directory` (or another agent missing) after a preset loads | A layer cached by an older sshell version may contain a broken install. Run once with `--rebuild-cache` (e.g. `sshell --preset codex --rebuild-cache`); current versions verify the CLI before caching |
| `Preset "…" failed building layer … during "…"` | The setup step failed (often a network or package mirror problem) and nothing was cached. Check `--net`, then retry |
| `Non-interactive stdin; discarding changes.` | Expected in scripts; see [section 3](#3-scripting-ci-and-one-shot-commands) |
| Network warning on every launch | Pass `--net`, `--net=local` or `--no-net`, or set `SSHELL_NO_NET_WARNING=1` |
| `exec format error` on a downloaded binary | The guest is Linux aarch64; use arm64 builds |
| Writes in `/work` stop around 128 MiB | Overlay limit; put large scratch data in `/tmp` |
| `vm stop` refuses | Pending changes: `vm commit`, or `vm stop <name> --discard` |
| `vm attach` refused | Another client is attached, or the console already exited (use `vm exec`) |
| Instance shows `unreachable` / `failed` | See `~/.sshell/instances/<name>/supervisor.log`; then `vm rm` and start again |
| MCP client can't find `sshell` | Use the absolute path from `which sshell` |
| MCP attaches to the wrong session | Only the latest Notes/Explorer/`serve` session is discoverable; use `--url` and `--token` |
| `401` from the control API | Send the current `Authorization: Bearer <token>` |
| `EADDRINUSE` | Choose another `--port`/`--forward` host port, or use `0` for a free one |
| Cache using lots of disk | `sshell cache list`, then `sshell cache clear [--distro d]` |

## 15. Developing sshell itself

```sh
git clone https://github.com/rwrife/sshell.git && cd sshell
npm ci
npm run typecheck
npm run compile        # commit regenerated dist/ with source changes (CI checks it)
npm test               # unit + live VM integration tests
npm link               # use your checkout as the global `sshell`
npm run sea:blob       # bundle + Node single-executable blob
```

Other install sources: `npm install -g git+ssh://git@github.com/rwrife/sshell.git`,
or pin a reviewed commit with `npm install -g github:rwrife/sshell#<commit-sha>`.
Pushing a `v*` tag runs [`release.yml`](../.github/workflows/release.yml) to build
standalone binaries for macOS arm64, Linux x64 and Windows x64 with
`SHA256SUMS.txt`. The original architecture plan is in [BUILD_PLAN.md](../BUILD_PLAN.md).
