# sshell — Cross-Platform Ephemeral Secure Shell & Sandboxed Desktop Apps

`sshell` launches an isolated Linux kernel over WebAssembly (`unkernel`) in under a second with **no Docker, no hypervisor, no daemon, and no network by default**. Every filesystem write is captured in an in-memory Copy-on-Write (`OverlayFs`) layer — your host disk stays untouched until you inspect the diff and explicitly commit changes.

It also powers **native-feeling desktop apps** whose entire backend and filesystem access run inside the isolated Linux VM — starting with the built-in **SShell Notes** demo app.

## Quick Setup (macOS, Windows, Linux)

Requires **Node.js 24+**.

```sh
# 1. Install globally from npm (or from this repo via `npm install && npm run build && npm link`)
npm install -g sshell

# 2. Pre-cache the offline Linux VM & install the native desktop icon for SShell Notes
sshell setup
```

### What `sshell setup` installs (no Terminal needed to launch!)

| Platform | Installed Desktop Launcher | How It Opens |
| --- | --- | --- |
| **macOS** | `~/Applications/SShell Notes.app` (or `/Applications` with `--system`) with custom `.icns` icon | Native macOS `NSWindow` + `WKWebView` (or Chrome/Edge `--app=`) — drag to your Dock or launch via Spotlight |
| **Windows** | Start Menu & Desktop `SShell Notes.lnk` shortcuts with custom `.ico` icon (hidden launcher, no CMD flash) | Chromeless Microsoft Edge / Chrome `--app=` desktop window |
| **Linux** | `~/.local/share/applications/sshell-notes.desktop` + 512px PNG icon | Chromeless Chrome/Chromium `--app=` window or default browser |

To remove the desktop launcher later (your notes folder is never deleted):

```sh
sshell uninstall
```

---

## Demo App: SShell Notes

Launch from your **Applications / Dock / Start Menu icon** (defaults to `~/Documents/SShell Notes` with a starter `Welcome.md`), or from any folder in your terminal:

```sh
# Open Notes on the current directory's .md files
sshell notes

# Open Notes on a specific folder
sshell notes --workdir ~/Documents/notes

# Open in your default browser (e.g. Safari → File → Add to Dock for PWA install)
sshell notes --browser
```

### Features
- **Runs inside an offline Linux 7.x Wasm VM** — all `.md` listing, reading, writing, renaming, deleting, and full-text `grep` search execute inside the sandboxed Linux kernel over `vsock`.
- **Copy-on-Write Protection** — edits save live into VM memory without touching your host disk.
- **One-Click Save & Diff Review** — press `Cmd/Ctrl + Shift + S` (or click **Save to Disk**) to commit, or click the **`N uncommitted`** pill to view unified diffs, selectively commit specific notes, or revert changes.
- **Live Folder Switcher** — click **Open Folder…** in the sidebar to hot-swap to any other folder of `.md` files using the native OS folder dialog.
- **Built-in Sandbox Shell** — click **Shell** in the top bar to run Linux commands inside `/work` and watch notes update live.
- **Installable Offline PWA** — includes `/manifest.webmanifest`, `/sw.js`, and generated PNG/SVG app icons.

---

## Ephemeral Secure Shell CLI

```sh
# Drop into an interactive isolated Alpine Linux shell mounted at /work
sshell

# Run a single command and review the diff before committing
sshell -- sh -c "echo 'hello' > demo.txt"

# Show unified diff on exit without prompting to commit
sshell --dry-run -- sh -c "sed -i 's/foo/bar/g' README.md"

# Discard all changes automatically on exit
sshell --auto-discard -- sh -c "rm -rf *"

# Use Debian instead of Alpine, or opt into host networking
sshell --distro debian --net

# Forward a guest server port to host 127.0.0.1 over vsock (works even offline!)
sshell --forward 3000:3000
```

---

## Native Apps & AI Agents Integration

### Local Control HTTP/SSE Server (`sshell serve`)
Run a warm Linux sandbox that native host apps and scripts can talk to over localhost:

```sh
sshell serve --workdir ./my-project --port 4400
```

Authenticated endpoints (`Authorization: Bearer <token>`):
- `GET /__sshell/status` — VM & `OverlayFs` memory stats
- `GET /__sshell/changes` — uncommitted additions, modifications, deletions & external host conflicts
- `GET /__sshell/diff` — unified text diffs
- `GET /__sshell/events` — Server-Sent Events stream for real-time filesystem mutations
- `POST /__sshell/exec` — execute commands inside the warm VM (`{ "shell": "..." }`)
- `POST /__sshell/commit` — atomically commit all or selected paths (`{ "paths": [...], "force": false }`)
- `POST /__sshell/discard` — instant rollback of a single path or entire session (`{ "path": "..." }`)
- `POST /__sshell/switch-workdir` / `POST /__sshell/pick-folder` — hot-swap mounted host folder

### Built-in Local MCP Server for External AI Agents (`sshell mcp`)
External MCP-compatible agents (Claude Desktop, Cursor, Antigravity, Codex, etc.) can send commands and read/write files directly inside **either your live running desktop app (`SShell Notes` / `sshell serve`) or a standalone ephemeral VM**:

#### 1. Attach to a live running `SShell Notes` or `sshell serve` VM (recommended)
Every running `SShell Notes` or `sshell serve` instance exposes a local Streamable HTTP MCP endpoint (`POST /__sshell/mcp`) and registers itself in `~/.sshell/session.json` (mode `0600`).

Point any stdio MCP client at `sshell mcp --attach` (or click **Agent (MCP)** right inside the **SShell Notes** top bar to copy the JSON):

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

When an external agent runs `sandbox_exec` or `sandbox_write_file`, the edits appear **live** inside your open **SShell Notes** window (in VM memory) for you to review and commit!

#### 2. Standalone ephemeral MCP sandbox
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

Tools exposed: `sandbox_exec`, `sandbox_list_files`, `sandbox_read_file`, `sandbox_write_file`, `sandbox_status`, `sandbox_changes`, `sandbox_diff`, `sandbox_commit`, `sandbox_reset`.

---

## Local Development

```sh
npm install
npm run typecheck
npm run build
npm test
npm run setup     # Build & install the SShell Notes desktop app on this machine
npm run sea:blob  # Bundle dist/bundle.cjs + Node SEA preparation blob
```
