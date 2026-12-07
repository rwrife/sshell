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

1. [Core `sshell` Setup (macOS, Windows, Linux)](#1-core-sshell-setup-macos-windows-linux)
2. [Using the Ephemeral Secure Shell CLI](#2-using-the-ephemeral-secure-shell-cli)
3. [Demo App: SShell Notes (Separate Installer)](#3-demo-app-sshell-notes-separate-installer)
4. [Connecting External AI Agents (Local MCP) & Native Apps](#4-connecting-external-ai-agents-local-mcp--native-apps)
5. [Building New Applications on Top of `sshell`](#5-building-new-applications-on-top-of-sshell)
6. [Development & Standalone SEA Binaries](#6-development--standalone-sea-binaries)

---

## 1. Core `sshell` Setup (macOS, Windows, Linux)

### Prerequisites
- **Node.js 24+** (`node -v`) on macOS, Windows, or Linux (or download a prebuilt zero-dependency binary from GitHub Releases).

### Install from Source (Current Repository)

```sh
git clone https://github.com/rwrife/sshell.git
cd sshell
npm install
npm run build
npm link        # puts `sshell` on your PATH globally
```

*(Once published to npm, this collapses to `npm install -g sshell`.)*

### Initialize the Offline Linux VM

Pre-download and verify the Linux distro image once so every future `sshell` invocation boots offline in `< 1s`:

```sh
sshell setup                 # pre-caches Alpine Linux (~4 MB)
sshell setup --distro debian # optional: pre-cache Debian 13 (~78 MB)
```

> `sshell setup` only prepares the core `sshell` runtime — it does **not** install any demo desktop apps. To install the optional **SShell Notes** demo app, see [Section 3](#3-demo-app-sshell-notes-separate-installer).

---

## 2. Using the Ephemeral Secure Shell CLI

Run `sshell` from any directory to drop into an isolated Linux shell mounted at `/work`:

```sh
# Interactive Alpine Linux shell over the current directory
sshell

# Run a single command and review changes before committing
sshell -- sh -c "echo 'hello from Linux' > demo.txt"

# Preview the unified diff on exit without prompting to commit
sshell --dry-run -- sh -c "sed -i 's/foo/bar/g' README.md"

# Discard all changes immediately on exit
sshell --auto-discard -- sh -c "rm -rf *"

# Use Debian, enable host networking, or target a different folder
sshell --distro debian --net --workdir ./my-project

# Forward a guest TCP port to host 127.0.0.1 over vsock (works even offline!)
sshell --forward 3000:3000
```

When you exit a session with edits, `sshell` prints a colorized summary and asks before touching your disk:

```text
Session changes:
  + demo.txt (added)
  ~ README.md (modified)
  - old-script.sh (deleted)

Apply changes to /path/to/your/project? [y]es / [d]iff / [N]o:
```

Commits are pre-validated against `../` path traversal, symlink escapes, and external host-file conflicts, then written atomically via sibling temp files + `rename`.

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

#### 1. Import the `sshell` SDK and boot your guest app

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
