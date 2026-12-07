<p align="center">
  <img src="assets/hero.png" alt="sshell" width="100%" />
</p>

<p align="center">
  <strong>Ephemeral, sandboxed shell environments for safe agentic coding.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-00d2ff?style=flat-square" alt="Platforms" />
  <img src="https://img.shields.io/badge/isolation-ephemeral%20sandbox-8a2be2?style=flat-square" alt="Isolation" />
  <img src="https://img.shields.io/badge/workflow-diff%20%26%20commit--back-2ea44f?style=flat-square" alt="Diff and Commit-Back" />
</p>

---

## What is `sshell`?

`sshell` launches a lightweight, isolated Linux sandbox directly from any folder on your machine—so you can let AI coding agents write code, run tests, install dependencies, and execute shell commands at full speed without putting your host OS or local filesystem at risk.

Your working directory is mounted ephemerally inside the sandbox. Nothing touches your real disk until you review the changes and explicitly commit them back.

## Built for Safe Agentic Coding

Running autonomous coding agents (Claude Code, Codex, Gemini CLI, or custom agent loops) usually forces a trade-off between **constant approval prompts** and **giving an LLM unrestricted access to your machine**. `sshell` removes that trade-off:

- **Ephemeral Workspace Mounting** — Launch `sshell` from any project directory to mount it into a disposable micro-Linux / unikernel environment. Every write stays trapped in the ephemeral overlay.
- **Explicit Commit-Back** — Zero silent mutations on your host. Inspect a clean diff of everything the agent changed, cherry-pick or apply approved edits back to disk, or discard the entire session in one command.
- **Autonomous Mode Without the Blast Radius** — Let agents run freely without babysitting every command. Accidental `rm -rf`, runaway package installs, and broken build scripts stay completely contained.
- **Host & Secret Isolation** — Keep your host dotfiles, SSH keys, cloud credentials (`~/.aws`, `~/.kube`), and browser data out of reach from untrusted code or prompt-injected tool calls.
- **Network & Resource Guardrails** — Constrain outbound network access and system resources so rogue scripts can't exfiltrate data or starve your machine.
- **Native Cross-Platform Workflow** — Runs from your existing terminal on macOS, Linux, and Windows with fast startup and minimal overhead.

## How It Works

```bash
# 1. Navigate to any local project
cd my-project

# 2. Drop into an isolated ephemeral shell
sshell

# 3. Run your coding agent freely inside the sandbox
#    (install packages, run tests, refactor, iterate)
claude --dangerously-skip-permissions

# 4. Exit, review changes, and explicitly commit back to host disk
exit
```

> **Note:** Update the CLI commands above to match your current implementation flags (e.g., `diff`, `commit`, or `discard` subcommands).

## Brand Assets

| Asset | File | Usage |
| :--- | :--- | :--- |
| **Hero Banner** | `assets/hero.png` | README header & social preview |
| **App / Repo Logo** | `assets/logo.png` | Avatar, docs icon, and badges |

<p align="center">
  <img src="assets/logo.png" alt="sshell logo" width="120" />
</p>

# sshell — Cross-Platform Ephemeral Secure Shell & Sandboxed App Platform

`sshell` launches an isolated Linux kernel over WebAssembly (`unkernel`) in under a second with **no Docker, no hypervisor, no background daemon, and no network access by default**. Every filesystem mutation happens inside an in-memory Copy-on-Write (`OverlayFs`) layer — your host disk is never modified until you inspect the diff and explicitly commit changes.

Beyond an interactive secure shell, `sshell` provides an **SDK and runtime for building native-feeling desktop applications** whose backend logic, tools, and filesystem access run inside the isolated Linux VM while presenting a native desktop window and a local MCP interface for external AI agents.

---

## Table of Contents

1. [Installing & Setting Up the `sshell` Terminal Application](#1-installing--setting-up-the-sshell-terminal-application)
2. [Using the `sshell` Terminal Application](#2-using-the-sshell-terminal-application)
3. [Demo App: SShell Notes (Separate Installer)](#3-demo-app-sshell-notes-separate-installer)
4. [Connecting External AI Agents (Local MCP) & Native Apps](#4-connecting-external-ai-agents-local-mcp--native-apps)
5. [Building New Applications on Top of `sshell`](#5-building-new-applications-on-top-of-sshell)
6. [Development & Standalone SEA Binaries](#6-development--standalone-sea-binaries)

---

## 1. Installing & Setting Up the `sshell` Terminal Application

### Option A: Install Directly from GitHub via npm (macOS, Windows, Linux)

Requires **Node.js 24+** (`node -v`). No npm registry publish required — `npm` clones the repository and automatically compiles TypeScript via the `"prepare"` script:

```sh
# Install globally from GitHub (public repo or HTTPS git credentials)
npm install -g github:rwrife/sshell

# Or over SSH (recommended for private repos)
npm install -g git+ssh://git@github.com/rwrife/sshell.git

# Or pin to a specific release tag / branch
npm install -g github:rwrife/sshell#v0.1.0
```

Verify the CLI is installed:

```sh
sshell --version
sshell --help
```

*(Alternatively, for local development from a cloned checkout: `git clone https://github.com/rwrife/sshell.git && cd sshell && npm install && npm run build && npm link`.)*

### Option B: Standalone Zero-Dependency Binary (No Node.js Required)

Download the prebuilt Node SEA executable for your OS from **GitHub Releases**:
- **macOS (Apple Silicon)**: `sshell-macos-arm64` → `chmod +x sshell-macos-arm64 && mv sshell-macos-arm64 /usr/local/bin/sshell`
- **Linux (x64)**: `sshell-linux-x64` → `chmod +x sshell-linux-x64 && mv sshell-linux-x64 ~/.local/bin/sshell`
- **Windows (x64)**: `sshell-win-x64.exe` → rename to `sshell.exe` and place in a folder on your `PATH`

### Pre-Cache the Offline Linux VM (Recommended Once)

```sh
sshell setup                 # pre-caches Alpine Linux (~4 MB) for instant offline boots
sshell setup --distro debian # optional: pre-cache Debian 13 (~78 MB)
```

> `sshell setup` only prepares the core `sshell` terminal runtime — it does **not** install any demo desktop apps. To install the optional **SShell Notes** demo app, see [Section 3](#3-demo-app-sshell-notes-separate-installer).

---

## 2. Using the `sshell` Terminal Application

### Basic Usage

```sh
# Launch an interactive isolated Alpine Linux shell mounted to your current directory
sshell

# Run a single command inside the sandbox and inspect/commit changes on exit
sshell -- sh -c "echo 'hello from Linux' > demo.txt"

# Use Debian instead of Alpine
sshell --distro debian
```

### Filesystem Mounting Modes

| Mode | Command | Behavior |
| --- | --- | --- |
| **Current folder** *(default)* | `sshell` | Mounts your current directory at `/work` via in-memory Copy-on-Write (`OverlayFs`). Host disk is never modified until you review and commit. |
| **Custom folder** | `sshell --mount /path/to/dir` *(or `--workdir /path/to/dir`)* | Mounts a different host folder at `/work` with Copy-on-Write protection. |
| **No mount (full isolation)** | `sshell --no-mount` | Mounts **nothing** from the host filesystem. The guest boots into an ephemeral Linux rootfs with zero visibility into host files and exits immediately with no commit prompt. |

```sh
# Default: current directory mounted at /work
sshell

# Mount a specific project folder
sshell --mount ~/projects/my-app

# Full filesystem isolation: zero host files mounted
sshell --no-mount
```

### Networking Isolation Modes

| Mode | Flag | Guest Access |
| --- | --- | --- |
| **No networking** *(default)* | *(default)* or `--net=none` / `--no-net` | Completely offline — guest has no network interface (`eth0` absent). |
| **Local host only** | `--net=local` *(or `--net local`)* | Guest can reach services listening on the **host machine's `127.0.0.1`** via **`10.0.2.2`** (or `host.sshell.local` / `host.docker.internal`). **All internet IPs and external DNS lookups are blocked.** |
| **Full internet** | `--net=full` *(or `--net full` / `--net`)* | Full outbound internet access through host sockets (e.g. `apk add`, `apt`, `curl`, `npm`). |

```sh
# Offline by default (no internet, no host network)
sshell

# Host-only local access: talk to a host dev server / DB / Ollama on 127.0.0.1:8000 with internet blocked
sshell --net=local -- sh -c "wget -qO- http://10.0.2.2:8000/health"
sshell --net=local -- sh -c "wget -qO- http://host.sshell.local:8000/health"

# Full internet access (e.g. install packages inside the ephemeral VM)
sshell --net=full --distro alpine

# Maximum isolation: no mounted host files AND no network at all
sshell --no-mount --net=none

# Expose a server running INSIDE the guest to host 127.0.0.1:3000 over vsock (works even with --net=none!)
sshell --forward 3000:3000
```

### Review & Explicit Commit Workflow

When you exit a mounted session with filesystem edits, `sshell` prints a colorized summary and prompts before writing anything to your host disk:

```text
Session changes:
  + demo.txt (added)
  ~ README.md (modified)
  - old-script.sh (deleted)

Apply changes to /path/to/your/project? [y]es / [d]iff / [N]o:
```

- Press **`d`** to inspect unified diffs for all modified text files (binary files are summarized safely).
- Press **`y`** to validate paths (blocking `../` traversal, symlink escapes, and external host conflicts) and commit atomically via sibling temp files + `rename`.
- Press **`Enter` / `n`** to discard everything cleanly.
- Use **`--dry-run`** to print the unified diff on exit without prompting, or **`--auto-discard`** to exit immediately discarding all changes.

---

## 3. Demo App: SShell Notes (Separate Installer)

**SShell Notes** is a standalone reference application built on top of `sshell` to demonstrate how a native-feeling desktop app can run its entire backend and filesystem operations inside an offline Linux VM.

### Install the Demo Desktop App (Optional, Separate Path)

```sh
# After installing/linking sshell:
sshell app notes install
# (or from this repo directly: `npm run setup:notes`)
```

What the separate Notes installer creates on each OS (no Terminal needed to launch!):

| Platform | Installed Desktop Launcher | Window Experience |
| --- | --- | --- |
| **macOS** | `~/Applications/SShell Notes.app` (`--system` for `/Applications`) + multi-res `AppIcon.icns` | Native macOS AppKit `NSWindow` + `WKWebView` (or Chrome/Edge `--app=`) — launch from Spotlight or drag to Dock |
| **Windows** | Start Menu & Desktop `SShell Notes.lnk` shortcuts + `.ico` icon + hidden launcher (no CMD flash) | Chromeless Microsoft Edge / Chrome `--app=` desktop window |
| **Linux** | `~/.local/share/applications/sshell-notes.desktop` + 512px PNG icon | Chromeless Chrome/Chromium `--app=` window or default browser |

### Try the Demo Walkthrough

1. **Launch SShell Notes**:
   - **Desktop icon**: Double-click **SShell Notes** in `~/Applications` (macOS), Start Menu/Desktop (Windows), or your Linux app launcher. It opens `~/Documents/SShell Notes` automatically with a starter `Welcome.md`.
   - **Terminal (any folder)**: Run `sshell notes` (or `sshell notes --workdir ./docs`) to open any folder's `.md` files.
   - **Browser / PWA mode**: Run `sshell notes --browser` (supports Safari **File → Add to Dock** and Chrome/Edge **Install App**).
2. **Create & edit `.md` notes**: Click **+ New Note** (`Cmd/Ctrl + N`) — files are written directly inside the offline Linux VM (`/work`) and searched with real Linux `grep`.
3. **Inspect diffs & commit to host disk**:
   - Your host disk stays untouched while you edit; the top bar shows **`N uncommitted`**.
   - Click **`N uncommitted`** to inspect unified diffs, selectively commit specific notes, or click **Revert** / **Discard All**.
   - Or click **`Save to Disk`** (`Cmd/Ctrl + Shift + S`) to commit immediately.
4. **Switch folders live**: Click **`Open Folder…`** in the bottom-left sidebar to hot-swap the mounted directory using the native OS folder picker without restarting the VM.
5. **Run Linux commands live**: Click **`Shell`** in the top bar and run `uname -a`, `ls -la`, or `echo "# From shell" > quick.md` — new `.md` files appear in the sidebar in real time.
6. **Connect an AI agent live**: Click **`Agent (MCP)`** in the top bar to copy the MCP config and watch an external agent create/edit notes inside your open window.

### Uninstall the Demo App

```sh
sshell app notes uninstall
# (or from this repo: `npm run uninstall:notes`)
```

Removes only the **SShell Notes** desktop launcher/icon — `sshell` itself and your `~/Documents/SShell Notes` folder remain untouched.

---

## 4. Connecting External AI Agents (Local MCP) & Native Apps

### Attach an External AI Agent to a Live Running Sandbox

Every running `SShell Notes` or `sshell serve` instance exposes an authenticated Streamable HTTP MCP endpoint (`POST /__sshell/mcp`) and writes an owner-only `~/.sshell/session.json` (`0600`) for local discovery.

Configure Claude Desktop, Cursor, Antigravity, Codex, or any MCP client:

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

Or run a standalone ephemeral MCP sandbox on a specific directory:

```json
{
  "mcpServers": {
    "sshell": {
      "command": "sshell",
      "args": ["mcp", "--standalone", "--workdir", "/path/to/project"]
    }
  }
}
```

You can also print the live config anytime with `sshell mcp --print-config`.

| MCP Tool | Purpose |
| --- | --- |
| `sandbox_exec` | Run a shell command in `/work` inside the isolated Linux VM |
| `sandbox_list_files` | List files and directories in the CoW `/work` workspace |
| `sandbox_read_file` | Read a UTF-8 file from `/work` |
| `sandbox_write_file` | Create/update a UTF-8 file in `/work` (immediately visible in live apps) |
| `sandbox_status` | Inspect VM distro, mounted host folder, network mode, and CoW stats |
| `sandbox_changes` | List uncommitted additions, modifications, deletions, and host conflicts |
| `sandbox_diff` | Return unified text diffs for all or a single path |
| `sandbox_commit` | Atomically commit all or selected paths to host disk |
| `sandbox_reset` | Instantly discard one path or all uncommitted changes |

### Local Control HTTP / SSE API (`sshell serve`)

Start a headless warm sandbox for native host apps or scripts:

```sh
sshell serve --workdir ./my-project --port 4400
```

Authenticated endpoints (`Authorization: Bearer <token>`):
`GET /__sshell/status`, `GET /__sshell/changes`, `GET /__sshell/diff`, `GET /__sshell/events` (SSE), `POST /__sshell/exec`, `POST /__sshell/commit`, `POST /__sshell/discard`, `POST /__sshell/pick-folder`, `POST /__sshell/switch-workdir`, `POST /__sshell/mcp`, `GET /__sshell/mcp-config`, `POST /__sshell/shutdown`.

---

## 5. Building New Applications on Top of `sshell`

Any desktop or agent-assisted application can be built on `sshell` using the same architecture that powers **SShell Notes**:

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

### Step-by-Step: Build Your Own Sandboxed Desktop App

#### 1. Add `sshell` as a dependency and boot your guest app

```sh
npm install github:rwrife/sshell
# or over SSH: npm install git+ssh://git@github.com/rwrife/sshell.git
```

```ts
import { MemoryFs } from "unkernel";
import {
  OverlayFs,
  SandboxSession,
  openNativeAppWindow,
  startControlServer,
} from "sshell";

const GUEST_PORT = 8080;

// 1. Mount the user's folder with Copy-on-Write protection
const overlay = new OverlayFs("/path/to/user/workspace");

// 2. Bundle your guest backend + static UI in a read-only MemoryFs mounted at /app
const appFs = new MemoryFs();
appFs.writeFile("/server.sh", `#!/bin/sh
# Minimal HTTP/1.1 handler running inside Linux against /work
read -r req
while IFS= read -r h; do h=$(printf '%s' "$h" | tr -d '\\r'); [ -z "$h" ] && break; done
body="<h1>Hello from isolated Linux!</h1><p>Files in /work: $(ls /work | wc -l)</p>"
printf 'HTTP/1.1 200 OK\\r\\nContent-Type: text/html\\r\\nContent-Length: %s\\r\\nConnection: close\\r\\n\\r\\n%s' "\${#body}" "$body"
`, { mode: 0o755 });

// 3. Boot the offline Linux VM with /work (CoW) and /app (read-only)
const session = await SandboxSession.start({
  distro: "alpine",
  enableNet: false,
  fs: overlay,
  extraMounts: [{ guestPath: "/app", fs: appFs, options: { readOnly: true } }],
});

// 4. Start your server inside the guest VM and wait until it accepts connections over vsock
const proc = await session.spawnPipes("/bin/sh", [
  "-c",
  `exec nc -lk -s 127.0.0.1 -p ${GUEST_PORT} -e /app/server.sh`,
]);
proc.stdout.cancel().catch(() => {});
proc.stderr.cancel().catch(() => {});
await session.waitForPort(GUEST_PORT);

// 5. Expose the guest app + authenticated Host Control Plane & Local MCP on 127.0.0.1
const server = await startControlServer({
  session,
  port: 4322,
  guestPort: GUEST_PORT,
  appName: "my-app",
  registerSession: true, // lets `sshell mcp --attach` connect automatically!
});

// 6. Launch a native desktop window (closing the window shuts down the VM)
const win = openNativeAppWindow(server.launchUrl, {
  title: "My Sandboxed App",
  onWindowClosed: async () => {
    await server.close();
    await proc.close();
    await session.stop();
  },
});
```

#### 2. Give Your App a Native Desktop Icon on macOS, Windows & Linux

Use `installDesktopApp()` from `"sshell"` inside your app's own install command — zero Electron, zero Xcode, zero external icon tools required:

```ts
import path from "node:path";
import { installDesktopApp } from "sshell";

await installDesktopApp({
  id: "my-sandbox-app",
  name: "My Sandbox App",
  bundleId: "com.example.mysandboxapp",
  description: "My isolated Linux desktop app",
  version: "0.1.0",
  executable: process.execPath,
  args: [path.resolve("./dist/my-app.js")],
  // Optional: pass your own .icns / .ico / .png bytes, or use the built-in icon
});
```

#### 3. Using the Built-In Host Control Plane from Your App's UI

Because `startControlServer()` exchanges the initial `?token=` launch URL for an `HttpOnly; SameSite=Strict` cookie on `127.0.0.1:<port>`, your frontend served from the VM can call:
- `GET /__sshell/changes` & `GET /__sshell/diff` — display live CoW diffs
- `new EventSource("/__sshell/events")` — react immediately to edits made by guest commands or external MCP agents
- `POST /__sshell/commit` — let the user explicitly approve writing changes to host disk (with path traversal, symlink escape, and external host conflict checks)
- `POST /__sshell/discard` — instant in-memory rollback
- `POST /__sshell/pick-folder` — open the native OS folder dialog and hot-swap `/work`
- `POST /__sshell/exec` — run Linux commands inside the VM

#### Security Boundary Guarantee
Because the guest VM has **no network by default**, code running inside the Linux guest **cannot** reach `127.0.0.1:<hostPort>` or call `/__sshell/commit`. Only the user's host window (via its `HttpOnly; SameSite=Strict` cookie) or an explicitly authorized local host client/MCP agent (via the per-session 256-bit Bearer token) can commit changes to the host disk.

> For a complete working reference, inspect [`src/apps/notes/`](src/apps/notes/).

---

## 6. Development & Standalone SEA Binaries

```sh
npm install
npm run typecheck     # TypeScript strict check
npm run build         # Compile ESM + type declarations to dist/
npm test              # Run full unit + live Alpine VM integration suite
npm run setup         # Pre-cache Linux VM for core sshell
npm run setup:notes   # Install the optional SShell Notes demo desktop app
npm run sea:blob      # Bundle dist/bundle.cjs + dist/sea-prep.blob for Node SEA
```

Tagging a release (`git tag v0.1.0 && git push --tags`) triggers [`.github/workflows/release.yml`](.github/workflows/release.yml) to build standalone zero-dependency Node 24 SEA executables for macOS arm64, Linux x64, and Windows x64 with `SHA256SUMS.txt`.
