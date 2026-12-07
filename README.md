<p align="center">
  <img src="assets/hero.jpg" alt="Vesyx — instant Linux, isolated execution" width="100%" />
</p>

<h3 align="center">Instant, ephemeral Linux shells and sandboxed desktop apps — powered by WebAssembly.</h3>

<p align="center">
  Boot a real Linux kernel in under a second with zero Docker, no hypervisor, and no daemon.<br/>
  Every file edit stays in memory until you review the diff and explicitly commit to disk.
</p>

<p align="center">
  <a href="#-getting-started">Getting Started</a> ·
  <a href="#-premade-launch-presets---preset">Launch Presets</a> ·
  <a href="#-demo-app-sshell-notes">Notes App Demo</a> ·
  <a href="#demo-app-sshell-explorer">Explorer App Demo</a> ·
  <a href="#-connect-ai-agents-local-mcp">Local MCP</a> ·
  <a href="docs/developer-guide.md">Developer Guide</a> ·
  <a href="#-technical-reference--development">Advanced Options &amp; Reference</a>
</p>

> **Vesyx (formerly sshell).** The `vesyx` command is the new primary CLI; `ves` and `sshell` remain aliases. Existing configuration paths, environment variables, hostnames, MCP endpoints and desktop launcher names are retained for compatibility in this transition. Install from `github:rwrife/sshell` until the repository is renamed.

---

### Why Vesyx?

- **Instant & Daemonless**: Boots a real Linux 7.x kernel over WebAssembly (`unkernel`) in `< 1s` on macOS, Windows, and Linux — no Docker, VMs, or root privileges.
- **Copy-on-Write by Default**: Mounts your working directory through an in-memory `OverlayFs`. Run untrusted scripts, AI agents, or risky commands freely; inspect unified diffs and save to disk only when ready.
- **Granular Isolation**: Mount the current folder, a custom folder, or nothing at all (`--no-mount`), and choose between full networking (`--net=full`, the default), host-only loopback (`--net=local`), or no networking (`--net=none`).
- **Private Multi-VM Networks**: Run several VMs from one manifest (`vesyx network up`) on named private networks with directional connection rules, per-VM ingress/egress endpoint allowlists, and explicit host publishing.
- **Sandboxed Desktop Apps & MCP**: Ship native-feeling desktop apps whose backend runs inside the isolated Linux VM (with a built-in `SShell Notes` demo) and attach external AI agents over local MCP.

For multi-VM networking, see the [networking setup and maintenance guide](docs/networking-guide.md)
and the [networking design](docs/networking-design.md).

---

## ⚡ Getting Started

Requires **Node.js 24+** (`node -v`). Copy and paste each step below on macOS, Windows, or Linux:

**No manual setup required:** install `vesyx`, then run it. The Linux image downloads and caches automatically on first launch; you do not need to run `vesyx setup`.

### 1. Install `vesyx`

```sh
npm install -g github:rwrife/sshell
```

### 2. Start a secure shell

```sh
vesyx
```

The first launch downloads the selected Linux image before starting your shell. This one-time host download requires internet access even with `--net=none`; that flag keeps the guest offline, not the host download. Later launches reuse the cached image and can run offline.

To prepare for offline use ahead of time, optionally run `vesyx setup` (or `vesyx setup --distro debian` for Debian). No demo desktop apps are installed automatically.

You are now inside an isolated Linux shell with your current folder mounted at `/work` in memory.

> **Networking is wide open by default.** The VM can reach the internet, your LAN, and services on your machine's loopback (via `10.0.2.2`), and vesyx prints a warning on launch to remind you. Use `--net=local` or `--no-net` to restrict it, pass `--net` to acknowledge full networking and hide the warning, or set `SSHELL_NO_NET_WARNING=1`.

### 3. Make a test edit and exit

Inside the `vesyx` prompt:

```sh
echo "hello from Linux" > demo.txt
exit
```

On exit, `vesyx` lists every change and asks before writing anything to your disk:

```text
Session changes:
  + demo.txt (added)

Apply changes to /path/to/your/folder? [y]es / [d]iff / [N]o:
```

Type `d` to inspect the diff, `y` to write changes to disk, or press **Enter** (`N`) to discard everything cleanly.

---

## Background VM Instances

Leave a VM running independently of your terminal, optionally give it a name, and reconnect to its **same console** later:

```sh
vesyx -d --name dev --preset node        # named, detached VM
vesyx vm start --no-mount               # detached VM with a generated vm-<id> name
vesyx --name scratch                    # start managed VM and attach immediately
vesyx vm list                           # all managed instances and observed states
vesyx vm status dev                     # JSON state, resources, forwards and pending changes
vesyx vm attach dev                     # reconnect; Ctrl+] detaches without stopping
vesyx vm exec dev -- node --version      # separate command in the same VM
vesyx vm logs dev                       # last 256 KiB of live console output
vesyx vm diff dev                       # review mounted-file changes
vesyx vm commit dev                     # explicitly save mounted-file changes to the host
vesyx vm stop dev                       # refuses if mounted-file changes are pending
vesyx vm stop dev --discard             # explicitly stop and discard pending changes
vesyx vm rm dev                         # remove a stopped/failed instance record and logs
```

`vm start` accepts the same distro, preset, environment, CPU, RAM, mount, networking, cache and port-forward flags as an ordinary shell. Names use 1–63 lowercase letters, digits, `_` or `-`, starting with a letter or digit. Existing names are never silently reused. Plain `vesyx` remains ephemeral and retains its existing exit/commit prompt.

Each instance has its own detached supervisor, private registry directory and authenticated loopback control server. Closing the terminal, losing a console connection, or pressing **Ctrl+]** does not stop the VM. Only one console client can attach at a time; terminal resizing and a bounded output replay are supported. Exiting the guest shell ends that console, **not** the VM: `vm exec`, `diff`, `commit` and `stop` remain available. Use a new instance for a new interactive console.

**Running is not saved:** guest RAM, shell state and uncommitted changes survive detaching, but not stopping, a supervisor crash, logout policies that kill user processes, or a host reboot. There is no snapshot/resume or automatic restart. Only `vm commit` persists mounted-file changes; guest-root edits are always volatile. Runtime environment values travel to the supervisor over a private pipe, not in command-line arguments or registry files. Console replay can contain command output, including secrets, and is held in memory only.

Records and startup diagnostics live in `~/.sshell/instances/<name>/` (override the registry root with `SSHELL_INSTANCE_DIR`). Status detects dead supervisors and reports unreachable live endpoints without killing possibly recycled PIDs. Managed instances do not overwrite the Notes/`serve` MCP discovery file. The implementation and follow-up boundaries are described in [the background VM design](BACKGROUND_VMS.md).

---

## 🚀 Premade Launch Presets (`--preset`)

Pass `--preset <name>` to automatically configure the recommended Linux distro, networking, allowlisted API key forwarding, and tool installation inside the ephemeral VM before dropping you into `/work`. Your host disk stays Copy-on-Write protected the entire time.

```sh
vesyx presets                    # list all built-in presets & aliases

vesyx --preset claude            # Anthropic Claude Code + git
vesyx --preset codex             # OpenAI Codex CLI (@openai/codex)
vesyx --preset copilot           # GitHub CLI (gh) + GitHub Copilot CLI
vesyx --preset antigravity       # Google Antigravity / Gemini CLI
vesyx --preset opencode          # OpenCode CLI
vesyx --preset powershell        # Microsoft PowerShell 7 (drops straight into pwsh)
vesyx --preset node,python       # combine multiple presets in one VM
vesyx --preset claude --env MY_CUSTOM_VAR=1
```

| Preset | Aliases | Auto-Installed Utilities | Defaults | Forwarded Host Env |
| --- | --- | --- | --- | --- |
| `claude` | `claude-code`, `anthropic` | `claude` (official aarch64), `git`, `curl` | `alpine`, `net=full` | `ANTHROPIC_API_KEY`, `CLAUDE_API_KEY`, `ANTHROPIC_BASE_URL` |
| `codex` | `openai-codex`, `openai` | `node`, `npm`, `@openai/codex`, `git` | `debian`, `net=full` | `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_ORG_ID` |
| `copilot` | `github-copilot`, `gh-copilot`, `gh` | `gh`, `node`, `@github/copilot`, `git` | `debian`, `net=full` | `GITHUB_TOKEN`, `GH_TOKEN` |
| `antigravity` | `agy`, `google-antigravity`, `gemini`, `gemini-cli` | `node`, `@google/gemini-cli`, `git` | `debian`, `net=full` | `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_CLOUD_PROJECT` |
| `opencode` | `open-code` | `opencode`, `git`, `curl` | `alpine`, `net=full` | `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY` |
| `powershell` | `pwsh`, `ps` | PowerShell 7 (`pwsh` arm64) — launches `pwsh` | `debian`, `net=full` | — |
| `node` | `nodejs`, `js`, `ts`, `typescript` | `nodejs`, `npm`, `git`, `curl` | `alpine`, `net=full` | `NPM_TOKEN` |
| `python` | `py`, `python3`, `uv` | `python3`, `pip`, `uv`, `git`, `curl` | `alpine`, `net=full` | — |
| `dev` | `devtools`, `tools` | `git`, `curl`, `jq`, `ripgrep`, `vim`, `nano`, `python3`, `nodejs` | `alpine`, `net=full` | — |

> Any explicit `--distro`, `--net`, `--mount`, or `--no-mount` flag always overrides a preset's defaults. Only the allowlisted env vars for your selected preset (plus any explicit `--env`) are forwarded into the sandbox.

### Docker-Style Distro-Aware Layer Caching

Preset installations are cached automatically as content-addressed sparse ext4 layers under `~/.cache/sshell/layers/v<unkernel>/<distro>/` (override with `SSHELL_CACHE_DIR`):

- **Separate caches per distro**: Layers for `alpine` and `debian` are hashed and stored independently, so `vesyx --preset claude` (Alpine) and `vesyx --preset claude --distro debian` never collide.
- **Shared base layers across presets**: Common foundation steps (such as `git/curl` and the `Node.js` runtime) are chained and reused across presets (`codex`, `copilot`, `antigravity`, or combined `--preset node,python`) via instant zero-copy CoW clones (`COPYFILE_FICLONE`).
- **Safe concurrent launches & offline reuse**: Every subsequent session attaches the cached leaf layer **read-only** with an ephemeral in-memory Copy-on-Write disk overlay (`snapshot: true`). You can run multiple instances of `vesyx --preset claude` concurrently with instant startup and zero redownloads — or even offline (`vesyx --preset claude --net=none`) once cached.
- **Clean builds**: Layers are always built in an isolated builder VM with no host `/work` directory mounted and no runtime API keys forwarded.

```sh
vesyx cache list                       # inspect cached layers & sparse disk usage per distro
vesyx cache list --distro debian       # inspect only Debian layers
vesyx cache clear                      # delete all cached layers
vesyx cache clear --distro alpine      # delete only Alpine layers
vesyx --preset claude --rebuild-cache  # force rebuild layers (e.g. pull latest CLI version)
vesyx --preset claude --no-cache       # bypass cache and install freshly in RAM
```

---

## 📝 Demo App: SShell Notes

**SShell Notes** is an optional, separate demo application built on top of `vesyx` to showcase a native-feeling desktop app running entirely inside an offline Linux VM.

### Install the Demo Desktop App

```sh
vesyx app notes install
# (or from a local checkout: `npm run setup:notes`)
```

This creates a double-clickable desktop app icon with **zero Terminal window**:
- **macOS**: `~/Applications/SShell Notes.app` (pass `--system` for `/Applications`) — launches a native AppKit `NSWindow` + `WKWebView` (drag to your Dock or open from Spotlight).
- **Windows**: Start Menu & Desktop `SShell Notes.lnk` shortcuts with custom `.ico` icon and hidden launcher (opens a chromeless Edge/Chrome desktop window with no CMD flash).
- **Linux**: `~/.local/share/applications/sshell-notes.desktop` + 512px PNG icon.

### Try It Out

- **Desktop icon**: Double-click **SShell Notes** (defaults to `~/Documents/SShell Notes` with a starter `Welcome.md`).
- **From any folder**: Run `vesyx notes` (or `vesyx notes --workdir ./docs`) to edit `.md` files in that directory.
- **PWA / Browser mode**: Run `vesyx notes --browser` (supports Safari **File → Add to Dock** and Chrome/Edge **Install App**).
- **Inside the app**:
  - Create/edit `.md` notes in VM memory with live Markdown split preview and Linux `grep` search.
  - Click **`Save to Disk`** (`Cmd/Ctrl + Shift + S`) or the **`N uncommitted`** pill to inspect unified diffs, selectively commit, or revert changes.
  - Click **`Open Folder…`** to hot-swap folders live with the native OS folder picker.
  - Click **`Shell`** to run Linux commands inside `/work` or **`Agent (MCP)`** to connect an external AI agent.

### Uninstall the Demo App

```sh
vesyx app notes uninstall
```

Removes only the desktop launcher/icon — `vesyx` and your notes folder are untouched.

---

## Demo App: SShell Explorer

**SShell Explorer** is a separate demo, with its own desktop launcher, window,
VM session, and default workspace (`~/Documents/SShell Explorer`). It shares the
Notes app's theme, sidebar, Linux shell, MCP connection, and change-review drawer.

```sh
vesyx app explorer install          # macOS .app, Windows shortcuts, Linux .desktop + icon
vesyx explorer                     # browse the current directory
vesyx explorer --workdir ./files    # browse a chosen folder
vesyx explorer --desktop           # use the default demo workspace
vesyx explorer --browser           # browser / PWA mode
vesyx app explorer uninstall       # remove only the launcher; keep all files
```

From a checkout, use `npm run setup:explorer` or `npm run explorer`.
Select files or folders in the sidebar; double-click a folder to enter it and use
**Up** to return to its parent. Create files/folders, rename entries, or use **Move**
with a destination path relative to `/work` (the destination folder must exist).
Deleting a folder includes its contents and requires confirmation.

Supported UTF-8 text files open in a simple editor. PNG, JPEG, GIF, WebP, and BMP
open in an image viewer. Other formats, binary/non-UTF-8 text, and files over
5 MiB show an explanatory message instead; symlinks are displayed but not followed.
All mutations remain in VM memory until **Save to Disk** or **Commit Selected**.
The **uncommitted** drawer shows diffs and lets you revert individual paths or
discard everything. **Open Folder** switches the host workspace using the native picker.
Explorer prefers localhost port 4322 (Notes uses 4321), falling back to an available port.
The desktop installer uses the same zero-Terminal launcher and native icon
formats as Notes on macOS, Windows, and Linux. On macOS, Explorer opens in an
AppKit window with its own SShell Dock icon and native App, Edit, and Window
menus, even when launched from the CLI. To pin a launcher that works when the
demo isn't running, drag the installed `SShell Explorer.app` to the Dock.

---

## 🤖 Connect AI Agents (Local MCP)

External MCP clients (**Claude Desktop, Cursor, Antigravity, Codex**, etc.) can execute commands and read/write files inside either a **live running `SShell Notes` / `vesyx serve` VM** or a **standalone ephemeral VM**.

### Attach to a Live Running Session

Every running `SShell Notes`, `SShell Explorer`, or `vesyx serve` instance serves a Streamable HTTP MCP endpoint (`POST /__sshell/mcp`) and registers itself in `~/.sshell/session.json` (`0600`). Add this to your MCP client config (or click **`Agent (MCP)`** in either app):

```json
{
  "mcpServers": {
    "sshell": {
      "command": "sshell",
      "args": ["mcp", "--attach"]
    }
  }
}
```

Edits made by the external agent appear **live** inside your open app window (in VM memory only) until you review and save them to disk.

### Standalone Ephemeral MCP Sandbox

```json
{
  "mcpServers": {
    "sshell": {
      "command": "sshell",
      "args": ["mcp", "--standalone", "--mount", "/path/to/project"]
    }
  }
}
```

Run `vesyx mcp --print-config` anytime to print ready-to-paste JSON for your current setup.

---

## 🧩 Building Apps on `vesyx`

Any desktop or agent-assisted app can be built on `vesyx` using the exported TypeScript SDK.

For an end-to-end walkthrough, read the **[Developer Guide](docs/developer-guide.md)**:
automated jobs, offline web hosting, native-feeling notepad and Explorer-style
apps, review/save workflows, MCP integration, packaging, and troubleshooting.

### Architecture

```text
┌──────────────────────────────────────────────────────────────────────┐
│ Host Process (Node 24 + sshell SDK)                                  │
│  • Native Window (macOS WKWebView / Windows Edge --app / Linux)      │
│  • Control Server (127.0.0.1:<port>)                                 │
│      ├── /*          ──▶ proxied over vsock to Guest App HTTP server │
│      └── /__sshell/* ──▶ host-only CoW diff, commit, folder, & MCP   │
└──────────────────────────────────┬───────────────────────────────────┘
                                   │ 9p (CoW FS) + vsock (TCP, offline!)
┌──────────────────────────────────▼───────────────────────────────────┐
│ Isolated Linux VM (unkernel / WebAssembly, offline by default)       │
│  • /app  (read-only MemoryFs carrying your app backend & UI)         │
│  • /work (OverlayFs CoW over the user's host folder)                 │
│  • Guest server listening on 127.0.0.1:<guestPort>                   │
└──────────────────────────────────────────────────────────────────────┘
```

### 1. Add `vesyx` and Boot Your Sandboxed App

```sh
npm install github:rwrife/sshell
```

```ts
import { MemoryFs } from "unkernel";
import {
  OverlayFs,
  SandboxSession,
  openNativeAppWindow,
  startControlServer,
} from "vesyx";

const GUEST_PORT = 8080;

// 1. Mount the user's workspace under Copy-on-Write protection
const overlay = new OverlayFs("/path/to/user/workspace");

// 2. Ship your guest backend & UI in a read-only MemoryFs mounted at /app
const appFs = new MemoryFs();
appFs.writeFile("/server.sh", `#!/bin/sh
read -r req
while IFS= read -r h; do h=$(printf '%s' "$h" | tr -d '\\r'); [ -z "$h" ] && break; done
body="<h1>Hello from isolated Linux!</h1><p>Files in /work: $(ls /work | wc -l)</p>"
printf 'HTTP/1.1 200 OK\\r\\nContent-Type: text/html\\r\\nContent-Length: %s\\r\\nConnection: close\\r\\n\\r\\n%s' "\${#body}" "$body"
`, { mode: 0o755 });

// 3. Boot the offline Linux VM
const session = await SandboxSession.start({
  distro: "alpine",
  netMode: "none",
  fs: overlay,
  extraMounts: [{ guestPath: "/app", fs: appFs, options: { readOnly: true } }],
});

// 4. Start your server inside the guest and wait until it accepts connections over vsock
const proc = await session.spawnPipes("/bin/sh", [
  "-c",
  `exec nc -lk -s 127.0.0.1 -p ${GUEST_PORT} -e /app/server.sh`,
]);
proc.stdout.cancel().catch(() => {});
proc.stderr.cancel().catch(() => {});
await session.waitForPort(GUEST_PORT);

// 5. Expose the guest app + Host Control Plane & Local MCP on 127.0.0.1
const server = await startControlServer({
  session,
  port: 4322,
  guestPort: GUEST_PORT,
  appName: "my-app",
  registerSession: true,
});

// 6. Launch a desktop window (also handle signals/Quit; see the Developer Guide)
openNativeAppWindow(server.launchUrl, {
  title: "My Sandboxed App",
  onWindowClosed: async () => {
    await server.close();
    await proc.close();
    await session.stop();
  },
});
```

### 2. Install Your App with a Native Desktop Icon

Use `installDesktopApp()` from `"sshell"` to create a macOS `.app` bundle, Windows Start Menu/Desktop `.lnk` shortcuts, or Linux `.desktop` entry — no Electron or Xcode needed:

```ts
import path from "node:path";
import { installDesktopApp } from "vesyx";

await installDesktopApp({
  id: "my-sandbox-app",
  name: "My Sandbox App",
  bundleId: "com.example.mysandboxapp",
  description: "My isolated Linux desktop app",
  version: "0.1.0",
  executable: process.execPath,
  args: [path.resolve("./dist/my-app.js")],
});
```

### Security Boundary

SDK sessions default to `netMode: "none"`, so guest processes cannot directly reach the host control server. Host controls require a per-session token or an `HttpOnly; SameSite=Strict` cookie established by the launch URL. The browser UI is trusted: its same-origin JavaScript can invoke controls, so never render untrusted active content there. Authorized local clients/MCP agents can also commit without an in-app confirmation. Commits validate paths, symlink boundaries, and (unless forced) host-file conflicts; file replacements are atomic, but multi-file commits are not rollback transactions. See the [Developer Guide's trust boundaries](docs/developer-guide.md#understand-the-boundaries) before exposing control capabilities.

> See [`src/apps/notes/`](src/apps/notes/) for the complete reference implementation.

---

## 🔧 Technical Reference & Development

### Advanced Shell Examples

```sh
# Pre-cache Debian 13 (~78 MB) in addition to the default Alpine image (~4 MB)
vesyx setup --distro debian

# Mount a different folder at /work (CoW)
vesyx --mount ~/projects/my-app

# Full filesystem isolation (mounts nothing from the host)
vesyx --no-mount

# Allow host-machine loopback only (10.0.2.2 / host.sshell.local), blocking all internet & external DNS
vesyx --net=local

# No network interface at all (fully offline)
vesyx --no-net

# Full networking (the default) without the launch warning
vesyx --net

# Run several VMs on private networks from a manifest (see docs/networking-guide.md)
vesyx network up examples/networks/web-db.network.json

# Run a single command and review the diff on exit
vesyx -- sh -c "echo 'hello from Linux' > demo.txt"

# Allocate custom virtual CPU cores (1–16) and RAM (64m–4g)
vesyx --cpus 4 --memory 3g
```

### Alternative Install Options

```sh
# Install over SSH (recommended for private repos)
npm install -g git+ssh://git@github.com/rwrife/sshell.git

# Pin to a specific release tag
npm install -g github:rwrife/sshell#v0.1.0
```

> **No Node.js?** Prebuilt standalone binaries (`sshell-macos-arm64`, `sshell-linux-x64`, `sshell-win-x64.exe`) are also published on **GitHub Releases**.

### CLI Modes & Flags

#### Mount Modes

| Mode | Flag | Behavior |
| --- | --- | --- |
| **Current folder** *(default)* | *(none)* | Mounts `cwd` at `/work` with in-memory Copy-on-Write (`OverlayFs`) |
| **Custom folder** | `--mount <path>` / `--workdir <path>` | Mounts `<path>` at `/work` with Copy-on-Write |
| **Full isolation** | `--no-mount` | Mounts nothing from host disk; guest starts in ephemeral `/home/user` |

#### Network Modes

| Mode | Flag | Behavior |
| --- | --- | --- |
| **Full** *(default)* | *(none)* / `--net=full` / `--net` | Wide-open outbound access via host sockets (internet, LAN, host loopback via `10.0.2.2`). Without an explicit `--net`, a warning is printed on launch |
| **Host loopback only** | `--net=local` / `--net local` | Reaches host `127.0.0.1` via `10.0.2.2` (`host.sshell.local` / `host.docker.internal`); all external IPs & external DNS blocked |
| **Offline** | `--net=none` / `--no-net` | No `eth0` interface at all |
| **Managed private networks** | `vesyx network up <manifest>` | Multiple VMs on named networks with per-VM allowlists ([guide](docs/networking-guide.md)) |

> `vesyx app notes` and SDK sessions (`SandboxSession.start`) stay offline (`none`) unless networking is requested explicitly.

#### Other Flags

- `--preset <name>` — Premade launch config with auto-installed tools (repeatable or comma-separated; run `vesyx presets` to list)
- `--list-presets` — Print all available premade launch presets and exit
- `--no-cache` — Disable preset layer caching (install freshly in RAM without reading or writing cache)
- `--rebuild-cache` / `--refresh-cache` — Force rebuild cached preset layers for the selected distro
- `--env <KEY[=VAL]>` — Pass an env var into the guest (omit `=VAL` to forward from host; repeatable)
- `--distro alpine|debian` — Guest Linux distro (default: `alpine`)
- `--cpus <n>` / `--cores <n>` — Virtual CPU cores (`1`–`16`, default: `1`; values `> 1` boot the SMP kernel over `worker_threads`)
- `--memory <size>` / `--mem <size>` / `--ram <size>` — Fixed guest RAM (`64m`–`4g`, e.g. `512m`, `2g`, `3072`; default: `2048` MiB)
- `--forward <host:guest>` — Forward host `127.0.0.1:<host>` to guest `127.0.0.1:<guest>` over `vsock` (works even with `--net=none`; repeatable)
- `--dry-run` — Print unified diff on exit without prompting to commit
- `--auto-discard` — Exit immediately without prompting, discarding all changes
- `-- <command...>` — Run a non-interactive or TTY command instead of `/bin/sh`

### MCP Tools & Local Control Server (`vesyx serve`)

Start a headless warm sandbox for native host apps:

```sh
vesyx serve --mount ./my-project --port 4400
```

| MCP Tool | Control HTTP Endpoint (`/__sshell/*`) | Description |
| --- | --- | --- |
| `sandbox_exec` | `POST /__sshell/exec` | Execute a command inside the warm VM |
| `sandbox_list_files` | — | List entries in the CoW `/work` filesystem |
| `sandbox_read_file` | — | Read a UTF-8 file from `/work` |
| `sandbox_write_file` | — | Write a UTF-8 file into `/work` (CoW memory, live cache refresh) |
| `sandbox_status` | `GET /__sshell/status` | VM distro, workdir, network mode, and `OverlayFs` memory stats |
| `sandbox_changes` | `GET /__sshell/changes` | Uncommitted additions, modifications, deletions & host conflicts |
| `sandbox_diff` | `GET /__sshell/diff` | Unified text diffs (all or single path) |
| `sandbox_commit` | `POST /__sshell/commit` | Atomically commit all or selected paths to host disk |
| `sandbox_reset` | `POST /__sshell/discard` | Discard one path or reset entire CoW overlay instantaneously |
| — | `GET /__sshell/events` | Server-Sent Events (SSE) stream of live `OverlayFs` mutations |
| — | `POST /__sshell/pick-folder` / `switch-workdir` | Open native OS folder dialog or hot-swap `/work` live |
| — | `POST /__sshell/mcp` / `GET /__sshell/mcp-config` | Streamable HTTP MCP endpoint & client config helper |

### Local Development & SEA Binaries

```sh
git clone https://github.com/rwrife/sshell.git
cd vesyx
npm install
npm run typecheck     # TypeScript strict check
npm run compile       # Compile ESM + type declarations to dist/ (commit dist/ when changing src/)
npm test              # Run unit + live Alpine VM integration tests
npm link              # Link local `vesyx` CLI globally
npm run setup         # Optional: pre-cache Alpine VM for offline use (otherwise automatic on first launch)
npm run setup:notes   # Install the optional SShell Notes demo desktop app
npm run sea:blob      # Bundle dist/bundle.cjs + dist/sea-prep.blob for Node SEA
```

Pushing a version tag (`git tag v0.1.0 && git push --tags`) triggers [`.github/workflows/release.yml`](.github/workflows/release.yml) to build standalone zero-dependency Node 24 SEA executables for macOS arm64, Linux x64, and Windows x64 with `SHA256SUMS.txt`.

See [`BUILD_PLAN.md`](BUILD_PLAN.md) for the original architecture and roadmap.
