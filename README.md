![Vesyx — Instant Linux. Isolated execution.](assets/hero.png)

<h1 align="center">Vesyx</h1>
<p align="center"><strong>Instant Linux. Isolated execution.</strong></p>

<h3 align="center">A disposable Linux sandbox for your folder. Nothing touches your disk until you say so.</h3>

<p align="center">
  <a href="#-quick-start">Quick start</a> ·
  <a href="#-try-these">Try these</a> ·
  <a href="#-advanced-scenarios">Advanced scenarios</a> ·
  <a href="docs/advanced-features.md">Advanced features guide</a> ·
  <a href="docs/developer-guide.md">Developer guide</a>
</p>

---

## Why Vesyx?

Running an AI coding agent, an unfamiliar install script or a risky refactor on
your real files is a gamble. `vesyx` boots a real Linux kernel (compiled to
WebAssembly) in under a second, mounts your current folder at `/work`, and
records every write, rename and delete **in memory**. When you exit, you see
exactly what changed and choose whether to keep it.

- **Instant and daemonless** — no Docker, hypervisor or admin rights. Works the
  same on macOS, Linux and Windows.
- **Copy-on-Write by default** — experiment freely, then review a diff and commit
  only what you want.
- **You choose the exposure** — mount a folder or nothing; full network, host-only
  or none at all.
- **Batteries included** — one-flag presets for Claude Code, Codex, Copilot CLI,
  Gemini, OpenCode, PowerShell, Node and Python, cached for instant offline reuse.
- **Built to be built on** — background VMs, private multi-VM networks, an MCP
  server for AI agents, an HTTP control API, and an SDK for sandboxed desktop apps.

## ⚡ Quick start

The CLI is available as `vesyx` or its short alias `ves`.

Runtime state uses `~/.vesyx/`, preset layers use `~/.cache/vesyx/`, environment
variables use the `VESYX_` prefix, and control endpoints use `/__vesyx/`.
Update integrations and reinstall desktop launchers when upgrading from a
previously branded installation; existing state is not automatically migrated.

Requires **Node.js 24+** (`node -v`).

**Try it out** without installing globally:

```sh
cd ~/some/project
npx vesyx --no-net
```

Or install globally for regular use:

```sh
npm install -g vesyx
cd ~/some/project
vesyx --no-net
```

The first launch downloads a small Linux image (~4 MB) and caches it; later
launches start instantly and work offline. `--no-net` keeps the VM fully offline,
the safest way to start. You are now in Linux with your folder at `/work`:

```sh
echo "hello from Linux" > demo.txt
rm README.md          # go ahead: your real file is untouched
exit
```

vesyx shows what changed and asks before writing anything:

```text
Session changes:
  - README.md (deleted)
  + demo.txt (added)

Apply changes to /Users/you/some/project? [y]es / [d]iff / [N]o:
```

Press `d` to see the diff, `y` to apply, or **Enter** to discard everything.

> Without `--no-net`, the VM has full network access (internet, LAN and your
> machine's local services) and vesyx prints a warning. Use `--net=local` for
> host services only, or `--net` to acknowledge full access.

### Getting started with Claude Code or Codex

Presets install the agent inside the VM and forward your API key from the host.
The agent edits copy-on-write files, so you can review its work before it
reaches your disk.

**Claude Code**

```sh
export ANTHROPIC_API_KEY=sk-ant-...    # forwarded into the VM
cd ~/projects/my-repo
vesyx --preset claude --net           # first run installs Claude Code, then it's cached
claude                                 # inside the VM, in /work
exit                                   # review: [y]es / [d]iff / [N]o
```

**OpenAI Codex**

```sh
export OPENAI_API_KEY=sk-...           # forwarded into the VM
cd ~/projects/my-repo
vesyx --preset codex --net
codex                                  # inside the VM, in /work
exit
```

You can also launch the agent directly and land on the review prompt when it
quits:

```sh
vesyx --preset claude --net -- claude
vesyx --preset codex --net -- codex
```

The first run of a preset needs internet access and takes a minute or two;
later launches reuse the cached layer and start in about a second. If you
prefer signing in over an API key, run `claude` or `codex` and follow its login
flow. That login lives only inside the VM and ends when you exit. Copilot,
Gemini (`antigravity`) and OpenCode work the same way; see
[Presets](docs/advanced-features.md#5-presets-ai-coding-agents-and-toolchains).

## 🧪 Try these

**Run a sketchy install script and see what it would do**

```sh
vesyx --no-net --dry-run -- sh -x ./install.sh   # prints the full diff, never writes
```

**Run tests offline and throw away the side effects**

```sh
vesyx --no-net --auto-discard -- sh -c "cd /work && ./run-tests.sh"
echo $?                       # the guest's exit code
```

**Preview a web server running inside the VM**

```sh
vesyx --preset python --forward 8080:8000 -- python3 -m http.server 8000 --bind 127.0.0.1
# open http://127.0.0.1:8080
```

**A throwaway Linux box with no files and no network**

```sh
vesyx --no-mount --no-net
```

**Keep a VM running after you close the terminal**

```sh
vesyx -d --name dev --preset node     # start in the background
vesyx vm attach dev                   # reconnect later (Ctrl+] to detach)
vesyx vm diff dev && vesyx vm commit dev
vesyx vm stop dev
```

## 🧭 Advanced scenarios

Each scenario links to step-by-step setup in the
[advanced features guide](docs/advanced-features.md).

| I want to… | How |
| --- | --- |
| Choose what the VM can see: another folder, no files, host-only or no network | [Shell options](docs/advanced-features.md#2-shell-options) |
| Use vesyx in scripts and CI, and understand when changes are kept | [Scripting and CI](docs/advanced-features.md#3-scripting-ci-and-one-shot-commands) |
| Run untrusted CI commands in disposable GitHub Actions sandboxes | [Disposable CI workflow guide](docs/ci-disposable-sandbox.md) |
| Run Claude Code, Codex, Copilot, Gemini, PowerShell, Node or Python with one flag | [Presets](docs/advanced-features.md#5-presets-ai-coding-agents-and-toolchains) |
| Prepare a laptop to work fully offline | [Layer caching and offline use](docs/advanced-features.md#6-preset-layer-caching-and-offline-use) |
| Leave an agent or dev server running, reattach later, commit at the end | [Background VMs](docs/advanced-features.md#7-background-vms) |
| Save results from automation only when checks pass | [Scripted background pipeline](docs/advanced-features.md#7-background-vms) |
| Run a web tier and a database in separate VMs with strict firewall rules | [Multi-VM private networks](docs/advanced-features.md#8-multi-vm-private-networks) |
| Lock an agent down to a few approved APIs | [Endpoint allowlists](docs/networking-guide.md#highly-restrictive-per-vm-endpoint-allowlists) |
| Let Claude Desktop, Cursor or another MCP client work inside a sandbox | [Connect AI agents over MCP](docs/advanced-features.md#9-connect-ai-agents-over-mcp) |
| Drive a warm VM from my own tool over HTTP | [Control server and HTTP API](docs/advanced-features.md#10-control-server-and-http-api) |
| Try the sandboxed Notes and Explorer desktop apps | [Demo desktop apps](docs/advanced-features.md#11-demo-desktop-apps) |
| Build my own desktop app whose backend runs in the VM | [SDK overview](docs/advanced-features.md#12-build-your-own-sandboxed-app) · [Developer guide](docs/developer-guide.md) |
| Look up a command, environment variable or file location | [Reference](docs/advanced-features.md#13-reference) |
| Fix something that isn't working | [Troubleshooting](docs/advanced-features.md#14-troubleshooting) |

## 📚 Documentation

- [Advanced features guide](docs/advanced-features.md) — every feature, with scenarios and reference
- [Networking guide](docs/networking-guide.md) — manifests, rules, operations · [design](docs/networking-design.md)
- [Developer guide](docs/developer-guide.md) — building apps on the SDK
- [Background VM design](BACKGROUND_VMS.md) · [Original build plan](BUILD_PLAN.md)

Contributing: `npm ci && npm run typecheck && npm test`. See
[Developing vesyx itself](docs/advanced-features.md#15-developing-vesyx-itself).
