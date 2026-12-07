# Building applications on sshell

sshell is both a CLI and a Node.js SDK for running Linux workloads inside an
ephemeral WebAssembly VM. You can use it for unattended jobs, local web services,
and desktop-style applications whose document operations happen in Linux while
the host owns the window and the decision to save files.

This guide targets the APIs exported by [`src/index.ts`](../src/index.ts).
Examples use JavaScript ES modules (`.mjs`) on **Node.js 24+**; the same exports
have TypeScript declarations. No Docker daemon or hypervisor is required.

## Contents

- [Choose an integration](#choose-an-integration)
- [Set up a development project](#set-up-a-development-project)
- [Understand the boundaries](#understand-the-boundaries)
- [Run automated processes](#run-automated-processes)
- [Host a web application](#host-a-web-application)
- [Build a native-feeling app](#build-a-native-feeling-app)
- [Implement review, save, discard, and folder switching](#implement-review-save-discard-and-folder-switching)
- [Attach agents with MCP](#attach-agents-with-mcp)
- [Package and install your app](#package-and-install-your-app)
- [Test and troubleshoot](#test-and-troubleshoot)

## Choose an integration

| Need | Starting point | Persistence policy |
| --- | --- | --- |
| Run a script in CI or on a schedule | `sshell --auto-discard -- command ...` | Discard workspace writes |
| Generate artifacts with explicit approval | `SandboxSession.exec()` and `commitOverlay()` | Commit only approved paths |
| Keep a VM warm for another local program | `sshell serve` or `startControlServer()` | Host control API |
| Preview an existing web server | CLI `--forward host:guest` | App-specific; workspace remains CoW |
| Host a web UI with review/save controls | `startControlServer({ guestPort })` | Same-origin host controls |
| Ship a notepad or file explorer | Guest app + host controls + `openNativeAppWindow()` | User reviews before host writes |

The bundled **SShell Notes** (`sshell notes`) is the notepad/editor reference and
**SShell Explorer** (`sshell explorer`) is the file-explorer reference; their
sources live in `src/apps/notes/` and `src/apps/explorer/`. The
[Explorer-style recipe](#explorer-style-app) below explains how to build a
similar app from the same primitives.

## Set up a development project

In a new application directory:

```sh
npm init -y
npm install github:rwrife/sshell
npx sshell setup --distro alpine
```

Commit your application's lockfile. For reproducible deployments, pin sshell to
a reviewed Git commit or release rather than tracking the repository head.
`setup` downloads the guest image on the **host**; `netMode: "none"` restricts
guest networking, not host-side image downloads. Pre-cache every required distro
before deploying to an offline machine.

Only examples that import `MemoryFs` need a direct `unkernel` dependency. Match
the version used by your installed sshell; at the time of this guide:

```sh
npm install unkernel@0.3.0-261202-b033dc7
npm ls sshell unkernel
```

Recheck sshell's dependency declaration when upgrading. Do not copy native
macOS/Windows executables or a host `node_modules` directory into Linux and
expect them to run. The current guest images use Linux aarch64 binaries; build
native dependencies in the guest for its distro (Alpine/musl or Debian/glibc).
Check `uname -m` inside the guest when selecting prebuilt tools.

For development **inside this repository**, use `npm ci`, then
`npm run compile`. The examples' `import ... from "sshell"` resolves to the
package's public `dist/index.js`; source changes require recompilation.

## Understand the boundaries

```text
Trusted host: Node.js application
  OverlayFs(user-selected folder)
  Window / browser -> 127.0.0.1:<host port>
                        |
                        +-- /__sshell/* -> authenticated host controls
                        +-- other URLs -> guest HTTP over vsock
                                             |
Isolated Linux guest                         |
  /app  read-only application bundle <-------+
  /work Copy-on-Write view of selected host folder
  /tmp  temporary guest data
```

- **Host code is not sandboxed.** Node filesystem calls, installers, and any
  `session.addCommand()` host bridge execute with the host user's permissions.
  Keep document manipulation in the guest and expose only narrow host actions.
- **CoW is not persistence or read isolation.** The guest can read the mounted
  workspace. Writes and deletions there stay in `OverlayFs` memory until the host
  commits them. Mount only the intended folder; omit `fs` (CLI `--no-mount`) when
  no host data is needed. The lower filesystem is live, not a frozen snapshot.
- **Stopping loses uncommitted state.** There is no automatic session restore.
  Guest `/tmp`, runtime package changes, and writes outside the workspace are
  ephemeral too. Cached preset layers are reusable installation artifacts, not
  saved application sessions.
- **The filesystem quota is separate from VM RAM.** `OverlayFs` defaults to a
  128 MiB upper-layer limit; configure `maxUpperBytes` deliberately. VM options
  are `cpus` (1-16) and `memoryMiB` (64-4096, default 2048). These are not a
  complete host resource or execution-time policy.

### Networking and trust

| `netMode` | Guest outbound access | Host-to-guest HTTP/forwarding |
| --- | --- | --- |
| `"none"` | No guest Ethernet interface | Available over vsock |
| `"local"` | Host loopback through `10.0.2.2` / `host.sshell.local` | Available |
| `"full"` | Outbound internet through host sockets | Available |

Guest `127.0.0.1` and host `127.0.0.1` are different. You do **not** need
`netMode: "full"` to show an offline guest web app in a host window.
`"local"` deliberately grants access to host-local services; it is not equivalent
to offline mode.

The control server binds only to host `127.0.0.1`. Its `/__sshell/*` endpoints
accept the session token via Bearer authorization, `X-SShell-Token`, query
parameter, or cookie. `launchUrl` exchanges its query token for an `HttpOnly;
SameSite=Strict` cookie and redirects to a clean URL. Treat the launch URL and
token as secrets: do not put them in telemetry, screenshots, source control, or
guest files.

**The web UI is trusted host-side code even when served by the guest.** Its
same-origin JavaScript can call control endpoints using the cookie. `HttpOnly`
prevents reading the cookie, not using its authority. Do not load untrusted HTML,
scripts, or unsanitized Markdown into this origin. Escape file names and text,
use `textContent` for document data, sanitize rendered Markdown, and apply a
suitable Content Security Policy. Never share this origin with arbitrary
workspace web content.

Non-control guest routes and raw forwarded ports are **not authenticated by the
control server**. Add application authentication if local access matters. The
proxy strips incoming cookie and authorization headers before forwarding to the
guest, so do not assume normal cookie/Bearer app authentication passes through
unchanged. Do not expose the control server or a token-bearing URL through a
public tunnel/reverse proxy. Public multi-user hosting requires a separate
authenticated gateway, per-user isolation, quotas, TLS, and an explicit
deployment/security design; it is not what the local desktop bridge provides.

## Run automated processes

### CLI: disposable jobs

```sh
# Inspect a generated diff without ever prompting or saving.
npx sshell --mount . --net=none --dry-run -- sh -c 'printf "generated\n" > report.txt'

# Run a job without a mounted host directory or a commit prompt.
npx sshell --no-mount --net=none --auto-discard -- sh -c 'uname -a'

# First populate the Python preset cache while online.
npx sshell --preset python --net=full --auto-discard -- python3 --version

# Later run with guest networking disabled and reuse that cache.
npx sshell --preset python --net=none --mount . --auto-discard -- python3 scripts/check.py
```

The shell examples use POSIX quoting (macOS/Linux or a suitable Windows shell).
Use the SDK's argument arrays when you need shell-independent invocation.
CLI command mode returns the workload's exit status; setup/commit errors can
return a failure status instead. Without `--dry-run` or `--auto-discard`, an
interactive session offers a commit prompt. Non-interactive stdin defaults to
discard, not auto-commit. Do not use a piped `yes` as a persistence policy.

sshell is not a scheduler. Let CI, cron, systemd, launchd, or Windows Task
Scheduler invoke the CLI or your host runner. Use absolute executable/workspace
paths, a known environment, bounded runtime, captured logs, and non-overlapping
runs. A fresh VM per job is the simplest isolation model.

### SDK: generate, inspect, and selectively persist

Save as `job.mjs` in your application directory. Pass an **existing** workspace
directory; test with an empty disposable folder first.

```js
import path from "node:path";
import {
  commitOverlay,
  formatChangesDiff,
  OverlayFs,
  SandboxSession,
} from "sshell";

const workspace = process.argv[2];
if (!workspace) throw new Error("Usage: node job.mjs <workspace> [--apply]");

const overlay = new OverlayFs(path.resolve(workspace), {
  maxUpperBytes: 32 * 1024 * 1024,
});
const session = await SandboxSession.start({
  distro: "alpine",
  netMode: "none",
  fs: overlay,
});

try {
  const result = await session.exec("/bin/sh", [
    "-c",
    'printf "Generated inside sshell\\n" > report.txt',
  ], {
    cwd: "/work",
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
  });
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  if (result.exitCode !== 0) {
    throw new Error(`Job failed: exit=${result.exitCode}, signal=${result.signal}`);
  }

  await session.sync();
  const changes = await overlay.collectChanges();
  process.stdout.write(formatChangesDiff(changes, { color: false }));

  if (process.argv.includes("--apply")) {
    // Explicit caller approval; never commit arbitrary job output by default.
    const saved = await commitOverlay(overlay, { paths: ["report.txt"] });
    console.log(`Saved ${saved.applied} change(s)`);
  } else {
    console.log("Preview only; stopping will discard all changes.");
  }
} finally {
  await session.stop();
}
```

```sh
node job.mjs ./workspace
node job.mjs ./workspace --apply
```

`exec()` returns `{ stdout, stderr, exitCode, signal }`. A nonzero exit is not
automatically an exception; check it before committing. Timeout, abort, and
transport failures can reject. Use `signal: AbortSignal.timeout(...)` for a
caller-owned deadline if appropriate. This example's `--apply` authorizes that
run's generated `report.txt`; it does not save a previous preview session.

Use argument arrays (`session.exec("/usr/bin/tool", ["--input", name])`) for
untrusted values, not string interpolation into `sh -c`. Forward only specific
secrets in individual exec/spawn `env` options; do not pass all of `process.env`.
The SDK does not automatically apply CLI preset defaults or forward runtime
credentials. `mergePresetConfigs()` can supply recommendations, but your host
must choose the distro/network and pass the needed environment explicitly.

### Long-running workers and warm sessions

Use `spawnPipes()` for workers with streaming output and `spawnPty()` only for
interactive terminals. A piped process exposes `stdin`, `stdout`, `stderr`,
`ended`, `kill()`, and `close()`. Drain **both** output streams (or cancel an
unneeded stream); unread output can block the guest. `ended` settles after the
streams have been consumed or cancelled. Close stdin when input is complete.

Own the lifecycle in the host: handle `SIGINT`/`SIGTERM`, stop accepting jobs,
wait for or cancel work, decide what to do with pending changes, close workers
and forwards, then `session.stop()` in `finally`. Do not share one writable
workspace among independent jobs without serialization and conflict handling.
The [web launcher below](#sdk-host-a-bundled-offline-web-ui) demonstrates output
draining, readiness checks, process-exit detection, and cleanup.

For a warm VM controlled by another local program:

```sh
npx sshell serve --mount ./workspace --net=none --port 4400
```

This supplies authenticated execution/CoW controls, **not** a guest web server.
Use its printed connection details privately; plain unauthenticated control
requests receive `401`. See [control API contracts](#control-api-contracts).

## Host a web application

### CLI: preview an existing server

For a directory containing a site, populate the Python preset cache as above,
then run:

```sh
npx sshell --preset python --net=none --mount ./site --forward 3000:8080 --auto-discard -- python3 -m http.server 8080 --bind 127.0.0.1 --directory /work
```

Open `http://127.0.0.1:3000`. Closing the browser tab does not stop the CLI;
stop the process with Ctrl+C. This is a local development server, not a public
production deployment. It exposes the mounted site's files to local clients;
do not point it at a folder containing secrets.

`--forward` is a raw TCP bridge. It does not create `/__sshell/*` controls,
inject authentication, or install dependencies. Use it for WebSockets and
framework development servers when you need TCP semantics. Configure the
framework's HMR host/port to match the host-facing port, and explicitly select
`--net=none` when a preset would otherwise enable internet.

### SDK: host a bundled offline web UI

Create these files:

```text
my-app/
  web-app.mjs          host runner
  guest/
    index.html        trusted UI / prebuilt frontend assets
    server.py         guest server
  workspace/          user documents (existing directory)
```

For `guest/index.html`, start with:

```html
<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>My sshell app</title>
  <h1>Hello from isolated Linux</h1>
  <p>The host serves this bundled page over an offline vsock connection.</p>
</html>
```

Save this minimal static server as `guest/server.py`:

```python
from http.server import HTTPServer, SimpleHTTPRequestHandler


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory="/app", **kwargs)


HTTPServer(("127.0.0.1", 8080), Handler).serve_forever()
```

This is deliberately a static development server. Replace it with your guest
framework/router for business logic; keep its document root separate from
`/work`. Add your prebuilt CSS/JS assets to the read-only app mount too.

Save this host launcher as `web-app.mjs`:

```js
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Writable } from "node:stream";
import { MemoryFs } from "unkernel";
import {
  openNativeAppWindow,
  OverlayFs,
  resolvePresets,
  startControlServer,
  startSessionWithPresets,
} from "sshell";

const root = path.dirname(fileURLToPath(import.meta.url));
const workspace = process.argv[2];
if (!workspace) throw new Error("Usage: node web-app.mjs <workspace> [--desktop]");

const appFs = new MemoryFs();
for (const name of ["server.py", "index.html"]) {
  appFs.writeFile(`/${name}`, await readFile(path.join(root, "guest", name)));
}

const session = await startSessionWithPresets({
  distro: "alpine",
  netMode: "none",
  presets: resolvePresets(["python"]),
  fs: new OverlayFs(path.resolve(workspace)),
  extraMounts: [{ guestPath: "/app", fs: appFs, options: { readOnly: true } }],
});

let server;
let worker;
let window;
let drains = [];
let finish;
const done = new Promise((resolve) => { finish = resolve; });
const onSignal = () => finish();
process.on("SIGINT", onSignal);
process.on("SIGTERM", onSignal);

try {
  worker = await session.spawnPipes("/usr/bin/python3", [
    "-u", "/app/server.py",
  ], { cwd: "/app" });
  drains = [
    worker.stdout.pipeTo(Writable.toWeb(process.stdout), { preventClose: true }),
    worker.stderr.pipeTo(Writable.toWeb(process.stderr), { preventClose: true }),
  ];
  const exited = worker.ended.then((end) => {
    throw new Error(`Guest server stopped unexpectedly: ${JSON.stringify(end)}`);
  });
  // Attach failure handling immediately, including while waiting for readiness.
  const failed = Promise.all([...drains, exited]);
  await Promise.race([session.waitForPort(8080, 15_000), failed]);
  const health = await session.fetchGuest(8080, "/");
  if (!health.ok) throw new Error(`Guest health check failed: ${health.status}`);
  await health.arrayBuffer();

  server = await startControlServer({
    session,
    guestPort: 8080,
    port: 0,
    appName: "my-app",
    registerSession: false,
    onShutdownRequested: () => finish(),
  });
  // Private local output only: this URL grants host-control access.
  console.log(`Open privately: ${server.launchUrl}`);

  if (process.argv.includes("--desktop")) {
    window = openNativeAppWindow(server.launchUrl, {
      title: "My sshell app",
      width: 1100,
      height: 760,
      onWindowClosed: () => finish(),
    });
    if (window.mode === "failed") {
      throw new Error(`Window launch failed: ${window.error}`);
    }
  }
  await Promise.race([done, failed]);
} finally {
  process.off("SIGINT", onSignal);
  process.off("SIGTERM", onSignal);
  // Attempt every teardown step, even if an earlier close fails.
  for (const close of [
    () => window?.close?.(),
    () => server?.close(),
    () => worker?.close(),
    () => session.stop(),
  ]) {
    try {
      await close();
    } catch (error) {
      console.error("Cleanup failed:", error);
      process.exitCode = 1;
    }
  }
  const results = await Promise.allSettled(drains);
  for (const result of results) {
    if (result.status === "rejected") {
      console.error("Output stream failed:", result.reason);
      process.exitCode = 1;
    }
  }
}
```

Pre-cache Python **before** launching this offline example:

```sh
npx sshell --preset python --distro alpine --net=full --auto-discard -- python3 --version
node web-app.mjs ./workspace
node web-app.mjs ./workspace --desktop
```

The SDK's `startSessionWithPresets()` installs/reuses the selected presets;
`SandboxSession.start()` alone does not install Python or Node. A cold preset
cache needs network access to build. Warm it for the same distro/version first;
do not turn on runtime internet just to make an offline app appear to work.
Package cache locations can be configured with `SSHELL_CACHE_DIR`.

The guest's listening port (8080) and host port are independent. `port: 0`
chooses a free host port; inspect `server.port` or `server.url`. `waitForPort()`
proves TCP readiness, not application health, hence the separate HTTP check.
Production launchers should also bound startup as a whole and remain cancellable
during boot, cache preparation, and health checks.

### Proxy capabilities and limits

`startControlServer({ guestPort })` reserves `/__sshell/*` for host controls and
proxies other paths through `session.fetchGuest()`. Do not define guest routes
in that reserved namespace. Use relative `/api/...` URLs in your UI so it stays
same-origin.

This is a buffered HTTP request/response proxy, not a general reverse proxy:
request bodies are limited to 16 MiB, responses are buffered, and there is no
WebSocket upgrade handler or streaming guest SSE proxy. Host control events
have a dedicated SSE implementation. Choose raw `session.forward()`/CLI
`--forward` for TCP/WebSockets, or design a separate host transport. That raw
port does not automatically share the control server's origin or authentication.

For Node web apps, use a cached `node` preset, install guest-compatible packages,
start the guest Node executable with `spawnPipes()`, and use the same readiness
and lifecycle pattern. Remember that installs into `/work/node_modules` consume
the overlay budget and are not persistent unless committed; keep dependency
builds separate from users' document folders.

## Build a native-feeling app

### Start with the notepad reference

Try the existing app without writing a launcher:

```sh
npx sshell notes --workdir ./workspace
npx sshell notes --workdir ./workspace --browser
npx sshell notes --workdir ./workspace --no-open --port 4321
```

Or embed it with `startNotesApp({ workdir, distro: "alpine", netMode: "none",
port: 0, noOpen: true })`; the returned object exposes `session`, `server`, and
`stop()`. `startNotesApp()` starts services but does not open a window itself.
Use `openNativeAppWindow(app.server.launchUrl, ...)` and stop the app in your
host lifecycle. The exported `runNotesAppCli()` provides that lifecycle for
the demo.

Follow the implementation in this order:

| Reference | What to adapt |
| --- | --- |
| [`src/apps/notes/index.ts`](../src/apps/notes/index.ts) | Read-only `/app`, CoW `/work`, guest daemon, readiness, lifecycle |
| [`guest-handler.ts`](../src/apps/notes/guest-handler.ts) | Guest HTTP document routes and Linux commands |
| [`ui.ts`](../src/apps/notes/ui.ts) | Sidebar, editor/preview, shortcuts, review dialog, shell, folder picker |
| [`pwa.ts`](../src/apps/notes/pwa.ts) | Manifest, icons, and service worker |
| [`src/utils/launcher.ts`](../src/utils/launcher.ts) | Platform window selection and fallbacks |

The Notes shell/BusyBox HTTP handler is useful for a tiny demo, not a substitute
for a fully featured web framework. For larger apps, keep the same separation
but replace the guest server and frontend.

### Explorer-style app

Reuse the web launcher above with a guest backend that implements a deliberately
small file API. These are **suggested app routes**, not built-in sshell endpoints:

| Guest app route | Behavior |
| --- | --- |
| `GET /api/entries?path=...` | List a workspace directory with type/size metadata |
| `GET /api/document?path=...` | Read a bounded text file, or download a binary |
| `PUT /api/document?path=...` | Write editor contents to `/work` only |
| `POST /api/directory` | Create a workspace directory |
| `POST /api/rename` | Rename a workspace file/directory |
| `DELETE /api/document?path=...` | Remove an entry in the CoW view |

Implement those operations in the **guest** with its standard filesystem APIs.
Decode URL input once; reject absolute paths, `..`, NUL, and invalid path
components. Enforce containment after resolving symlinks, not just with a string
prefix. Use argument arrays if invoking Linux tools. Bound request sizes, reads,
searches, and directory traversals; distinguish text/binary files and surface
permission/not-found errors. Do not execute files merely because they were
selected or previewed.

In the UI, combine a tree/sidebar, breadcrumb, file list, editor/preview pane,
context menus, keyboard shortcuts, and a visible pending-changes count. A guest
write means **staged in memory**, not **saved to disk**. Keep separate actions
for "Update buffer" and "Review / Save to Disk". Renames/deletes need previews
and confirmation, and binary changes need a metadata summary rather than a
misleading empty text diff.

Use one consistent workspace state model. Serialize save/discard/switch actions
with outstanding edits and worker mutations, refresh directory/document state
after each operation, and warn about unsent editor text as well as CoW changes.
The control API only knows about writes already sent to the guest/overlay.

### Window and PWA behavior

`openNativeAppWindow()` can select a Chromium-family `--app` window, macOS
AppKit/WKWebView fallback, or a normal browser. Inspect its `mode`:
`"native-webview"`, `"app-window"`, `"browser"`, or `"failed"`.
`preferBrowser: true` requests the normal browser.

`onWindowClosed` and the optional `close()` handle work for managed native
windows; **do not assume browser or Chromium app-window closure is observable**.
Provide an explicit Quit action (`POST /__sshell/shutdown` plus the host's
`onShutdownRequested` callback), signal handling, and a pending-changes policy.
The web example discards uncommitted work when stopped; a document app should
offer review/save/cancel before requesting shutdown.

Native-looking is not a full native-widget toolkit: your UI is HTML/CSS/JS.
Use accessible controls, focus management, platform-aware Cmd/Ctrl shortcuts,
responsive layouts, and visible status/error messages. A PWA additionally needs
a manifest, icons, and an intentional service-worker cache policy. Do not cache
tokens, control API responses, diffs, or private documents. A stable host port
helps installed PWAs reconnect, but a PWA cannot restart a stopped VM; the host
launcher must run again and establish the new session's authentication.

## Implement review, save, discard, and folder switching

### Control API contracts

After loading `server.launchUrl`, trusted same-origin frontend requests can use
the cookie. Native host clients should send `Authorization: Bearer <server.token>`
instead. Always check HTTP status and error bodies; HTTP `200` from `/exec`
still requires checking the returned guest `exitCode`.

| Method and path | Request / response notes |
| --- | --- |
| `GET /__sshell/status` | Distro, resources, network, workdir, overlay stats, forwards, change count |
| `GET /__sshell/changes` | `{ workdir, mounted, stats, conflicts, changes }`; entries include relative `path`, `kind`, `entryKind`, sizes, `binary` |
| `GET /__sshell/diff?path=notes.txt` | `{ summary, diff, count }`; omit `path` for all changes |
| `POST /__sshell/commit` | `{ "paths": ["notes.txt"] }` or `{}` for all; returns `{ ok, result }` |
| `POST /__sshell/discard` | `{ "path": "notes.txt" }` or `{}` to reset all; drops guest filesystem caches |
| `GET /__sshell/events` | Named SSE events `ready` and `fs-change`; refresh authoritative state on changes/reconnect |
| `POST /__sshell/exec` | `{ "cmd": "/bin/ls", "args": ["-la"], "cwd": "/work" }` or `{ "shell": "..." }` |
| `POST /__sshell/pick-folder` | `{}` opens native folder dialog; cancellation returns `cancelled: true` |
| `POST /__sshell/switch-workdir` | `{ "path": "/absolute/host/folder" }`; requires an existing host directory |
| `POST /__sshell/shutdown` | Calls your configured host shutdown callback; does not itself stop the VM |

Commit/diff paths are **workspace-relative POSIX paths**, e.g. `docs/a.md`, not
host paths or `/work/docs/a.md`. URL-encode query values. Omitted `paths` on
commit means all changes; send the user's exact reviewed selection explicitly.
Select dependent entries together: creating/deleting directories and renaming
files can involve more than one change entry.

Example frontend helper and explicitly selected save:

```js
async function control(route, body) {
  const response = await fetch(`/__sshell/${route}`, {
    method: body === undefined ? "GET" : "POST",
    credentials: "same-origin",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(data.message ?? data.error ?? "Control failed"), {
      status: response.status,
      details: data,
    });
  }
  return data;
}

// Invoke only after the user reviews and approves these changes.
await control("commit", { paths: ["notes.txt"] });
```

In your event handler, catch and display failures without marking the document
saved. Treat `401` as expired/missing authorization, `409` from commit as a host
conflict, `403` as a rejected unsafe commit, and other errors as failures needing
attention. Folder switching returns `409` with `error: "uncommitted"` while the
overlay is dirty. Show review/save/discard/cancel; do not blindly retry using
`force: true`.

`force: true` on **commit** bypasses host-change conflict checking, not path or
symlink validation. On **folder switching**, it allows discarding pending changes.
Neither should be an automatic retry strategy.

### Direct SDK equivalents and save guarantees

For host-owned UIs you can call the primitives directly:

```js
await session.sync();
const changes = await overlay.collectChanges();
const conflicts = await overlay.detectHostConflicts(changes);
const diff = formatChangesDiff(changes, { color: false });
// Display changes/conflicts/diff, then obtain explicit approval before commit.
await commitOverlay(overlay, { paths: ["notes.txt"] });

// After separately confirming a discard:
overlay.discardPath("draft.txt"); // overlay.reset() discards everything
await session.dropGuestFsCache();
```

This fragment uses `overlay`, `session`, `formatChangesDiff`, and `commitOverlay`
from the [job example](#sdk-generate-inspect-and-selectively-persist).
Call `session.switchWorkdir(newHostDir)` only after your own dirty-state check:
unlike the control endpoints, the SDK method does **not** prompt or reject dirty
state for you.

`commitOverlay()` checks external host modifications unless forced, validates
targets against traversal/symlink escapes, applies the selected changes, then
clears committed entries from the overlay. It throws `ConflictError` or
`SecurityError` for those failures. Catch them for actionable UI; do not turn
them into apparent success. Prefer this helper over low-level `commitChanges()`
when maintaining a live session.

File replacements use atomic writes, but a **multi-file commit is not a database
transaction**: an I/O failure during application can leave some operations
applied. There is no whole-batch rollback or lock against concurrent host writers.
Pause guest mutations during review/save, retain recoverable editor state,
reconcile the workspace after errors, and use backups/version control when
stronger recovery guarantees are needed. Do not promise that arbitrary failures
leave the entire host folder untouched.

## Attach agents with MCP

Opt in with `registerSession: true` when starting the control server. This writes
local discovery credentials to `~/.sshell/session.json` (owner-only permissions
on POSIX). A client can then connect:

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

Use a globally installed CLI or its absolute path for GUI clients that do not
inherit your shell's PATH. HTTP clients can use `server.mcpUrl` with Bearer auth;
`GET /__sshell/mcp-config` supplies connection snippets to an authorized caller.

The live tools include exec, list/read/write files, status, changes, diff, commit,
and reset. **An authorized MCP client can commit to the host without an in-app
confirmation.** Only connect trusted clients; there is no built-in read-only
or "execution but never commit" token scope. Host UI review is a workflow policy,
not a per-tool permission enforced on token holders.

Discovery is a single active-session file, not a multi-app registry: the last
registered session wins. For multiple concurrent apps, give clients explicit
URLs/tokens or manage separate `sessionDir` directories with SDK bridge options.
Keep credentials private and close the control server during shutdown.

## Package and install your app

Desktop installers create launchers; they do not bundle your source, Node
runtime, dependencies, distro cache, or guest runtimes. Put those in a stable
application location first, then register an absolute executable and entry path.
Do not rely on the launcher's working directory.

For example, save `install.mjs` beside `web-app.mjs`:

```js
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installDesktopApp } from "sshell";

const root = path.dirname(fileURLToPath(import.meta.url));
const installed = await installDesktopApp({
  id: "my-sshell-app",
  name: "My sshell app",
  bundleId: "com.example.mysshellapp",
  description: "An isolated local workspace app",
  version: "0.1.0",
  executable: process.execPath,
  args: [
    path.join(root, "web-app.mjs"),
    path.join(root, "workspace"),
    "--desktop",
  ],
});
console.log(installed);
```

Run `node install.mjs` after creating the workspace and warming the required
images/presets. A real app should ask for or create its document directory
deliberately; do not silently mount the user's home directory.

| Platform | Default launcher |
| --- | --- |
| macOS | `~/Applications/<name>.app`; `system: true` selects `/Applications` |
| Windows | Start Menu shortcut and, by default, Desktop shortcut with hidden launcher |
| Linux | User applications `.desktop` entry and icon |

`DesktopAppSpec` accepts custom `iconIcns`, `iconIco`, and `iconPng` bytes and
macOS `documentExtensions`. File-association metadata alone does not implement
opening documents: your application must handle launch arguments and platform
delivery behavior. See [`src/setup/install.ts`](../src/setup/install.ts) for
installer/uninstaller contracts.

For distribution, test from a clean user account with no development PATH,
browser assumptions, or warm caches. Pin guest dependencies, ship frontend
assets locally, plan first-launch download/offline provisioning, provide an
uninstaller using `uninstallDesktopApp()`, and handle updates without deleting
user documents. If replacing Node with a standalone binary, study the repo's
[`scripts/bundle.mjs`](../scripts/bundle.mjs),
[`sea-config.json`](../sea-config.json), and
[`release workflow`](../.github/workflows/release.yml).
Those build sshell's CLI, not an arbitrary custom app automatically; adapt the
entry point, asset loading, and packaging for your own launcher.

## Test and troubleshoot

Use temporary workspaces and ephemeral host ports in automated tests. The
existing [`test/app-and-control.test.ts`](../test/app-and-control.test.ts)
demonstrates a real offline VM, guest HTTP, CoW edits, authentication, selective
commit, MCP, and teardown. Also read the
[`commit`](../test/commit.test.ts),
[`overlay`](../test/overlay-fs.test.ts), and
[`isolation`](../test/isolation.test.ts) tests.

Before shipping your application, verify:

- Guest edits do not change host files before approval; stopping discards them.
- Selected saves preserve unselected edits; conflicts and unsafe paths are
  reported without pretending the operation succeeded.
- Untrusted filenames, Markdown, HTML, and API input cannot gain UI/control
  authority; no tokens or user documents enter logs or service-worker caches.
- Offline mode works with pre-cached images/presets; missing caches fail clearly.
- Startup failure, worker exit, output bursts, full overlay, and cancellation
  tear down the VM/server; repeated launches do not leak ports or workers.
- Folder switching and Quit protect both unsent editor buffers and pending CoW
  state, including in browser/app-window fallback modes.
- Clean-machine installation and uninstall work on every supported OS.

| Symptom | Check |
| --- | --- |
| Guest executable missing | `SandboxSession.start()` does not install presets; warm/select the right runtime and distro |
| Offline first launch fails | Host image cache and distro/version-specific preset cache must both exist |
| Guest server ready but HTTP fails | Check application health, guest loopback binding/port, stderr, and route paths |
| `502` from host app URL | Guest server crashed, has not started, or `guestPort` is wrong |
| `401` on controls | Open the current `launchUrl`, or send the current token; plain `server.url` does not authenticate |
| Browser document saved but host unchanged | Guest writes only stage changes; commit through the host after review |
| Host conflict on save | Review external edits; preserve both versions rather than automatically forcing |
| Worker hangs on output | Drain both stdout/stderr; `ended` waits for consumed/cancelled output |
| `ENOSPC` during writes | Inspect `overlay.getStats()` / control status; upper-layer quota is independent of VM RAM |
| Discard not immediately visible | SDK host-side reset/discard needs `dropGuestFsCache()`; also refresh UI state |
| HMR/WebSocket/streaming does not work | Use raw TCP forwarding or a custom transport, not the buffered HTTP proxy |
| Closing window leaves runner alive | Browser/app-window closure is not managed; use explicit Quit or signals |
| MCP attaches to wrong application | Single discovery file was replaced; use explicit connection details |
| Shortcut works only from a terminal | Use absolute executable/asset/workspace paths and provision GUI prerequisites |

For changes to sshell itself, run `npm run typecheck`, `npm run compile`, and
the relevant tests (`npm test -- test/app-and-control.test.ts` for app/control
integration). Commit regenerated `dist/` files when changing TypeScript source;
the repository's CI checks that they match.
