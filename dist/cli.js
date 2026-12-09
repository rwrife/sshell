#!/usr/bin/env node
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import readline from "node:readline/promises";
import sea from "node:sea";
import { fileURLToPath } from "node:url";
import pkg from "../package.json" with { type: "json" };
import { ensureDefaultNotesDir, runNotesAppCli, } from "./apps/notes/index.js";
import { ensureDefaultExplorerDir, runExplorerAppCli } from "./apps/explorer/index.js";
import { parseForwardSpec } from "./backend/forward.js";
import { parseCpuCount, parseMemoryMiB } from "./backend/session.js";
import { startSessionWithPresets, UnkernelBackend, } from "./backend/unkernel.js";
import { runMcpBridge, runMcpServer } from "./control/mcp.js";
import { startControlServer } from "./control/server.js";
import { readActiveSession } from "./control/session-file.js";
import { commitChanges, commitOverlay, ConflictError, SecurityError, } from "./fs/commit.js";
import { formatChangesDiff, formatSummary } from "./fs/diff.js";
import { OverlayFs } from "./fs/overlay-fs.js";
import { attachConsole } from "./instances/console.js";
import { runInstanceCommand, runInstanceWorker, startInstance, } from "./instances/manager.js";
import { validateInstanceName } from "./instances/registry.js";
import { formatDoctorReport, runDoctor } from "./doctor.js";
import { runNetworkCli } from "./network/cli.js";
import { formatPresetsList, mergePresetConfigs, resolvePresets, } from "./presets/index.js";
import { clearLayerCache, defaultLayerCacheDir, formatBytes, formatLayerCacheList, listCachedLayers, } from "./presets/layer-cache.js";
import { installNotesDesktopApp, installExplorerDesktopApp, runPlatformSetup, uninstallNotesDesktopApp, uninstallExplorerDesktopApp, } from "./setup/install.js";
export const HELP_TEXT = `Usage:
  vesyx [options] [-- <command...>]
  vesyx setup [options]                   Optional: pre-cache Linux image for offline use
  vesyx presets                           List all premade launch presets (--preset)
  vesyx cache [list|clear] [options]      Inspect or clear cached preset layers (per distro)
  vesyx doctor [--json]                   Check runtime prerequisites and local capabilities
  vesyx serve [options]                   Run a warm sandbox with Local Control HTTP/MCP API
  vesyx mcp [options]                     Run Vesyx MCP server (auto-attaches or standalone)
  vesyx vm start [--name <name>] [options] Start a detached VM (generated name if omitted)
  vesyx vm list                          List managed instances and states
  vesyx vm status|attach|stop|rm <name>    Inspect, reconnect, stop or remove an instance
  vesyx vm exec <name> -- <command...>    Execute a command inside a running instance
  vesyx vm diff|commit|logs <name>        Review/save mounted changes or replay console output
  vesyx network <validate|check|up> [file] Run multiple VMs on managed private networks
                                           (see "vesyx network --help")

Demo App (separate installer built on top of Vesyx):
  vesyx app notes [options]               Run the sandboxed Note Taker demo app
  vesyx app notes install [options]       Install the Vesyx Notes desktop app icon/launcher
  vesyx app notes uninstall [options]     Remove the Vesyx Notes desktop app icon/launcher
  vesyx notes [install|uninstall]         Shorthand for "vesyx app notes ..."
  vesyx app explorer [options]            Run the sandboxed file explorer demo
  vesyx app explorer install [options]    Install desktop icon/launcher
  vesyx app explorer uninstall [options]  Remove desktop icon/launcher only
  vesyx explorer [install|uninstall]      Shorthand for "vesyx app explorer ..."

Missing Linux images are downloaded automatically on first launch.

Options:
  -d, --background       Start a managed shell VM detached from this terminal
  --name <name>          Name a managed VM (without -d, attach immediately)
  --discard              Explicitly discard pending changes when using "vm stop"
                         In "vm attach", press Ctrl+] to detach without stopping the VM
  --preset <name>        Premade launch config with auto-installed tools (repeatable/comma-separated):
                         claude | codex | copilot | antigravity | opencode | powershell | node | python | dev
  --list-presets         Print all available premade launch presets and exit
  --no-cache             Disable preset layer caching (install freshly in RAM without reading/writing cache)
  --rebuild-cache        Force rebuild cached preset layers for the selected distro (--refresh-cache)
  --env <KEY[=VAL]>      Pass an env var into the guest (omit =VAL to forward from host; repeatable)
  --distro <name>        Guest Linux distro: alpine (default) | debian
  --cpus <n>             Virtual CPU cores: 1..16 (default: 1; alias: --cores)
  --memory <size>        Guest RAM: 64m..4g, e.g. 512m, 2g, 3072 (default: 2048 MiB; aliases: --mem, --ram)
  --mount <path>         Host directory to mount at /work (default: current directory)
  --workdir <path>       Alias for --mount <path>
  --no-mount             Do not mount any host directory (full filesystem isolation)
  --net[=<mode>]         Networking mode: full (default, wide open) | local (host 10.0.2.2 only) | none
                         Bare "--net" is shorthand for "--net=full"; pass --net to hide the warning
  --no-net               Shorthand for --net=none (no network interface at all)
  --forward <host:guest> Forward 127.0.0.1:<host> to guest:<guest> over vsock (repeatable)
  --port <port>          Host port for apps or "serve" (notes: 4321, explorer: 4322)
  --desktop              Use ~/Documents/Vesyx Notes or Vesyx Explorer if no --mount
  --browser              Open in default browser instead of native app window (for PWA install)
  --no-open              Do not auto-open the native demo app window
  --system               Install/uninstall macOS .app in /Applications (default ~/Applications)
  --skip-distro          Skip pre-caching Linux distro image during setup/install
  --no-desktop-shortcut  Skip Desktop shortcut on Windows during app install
  --attach               Attach "mcp" to a live running vesyx app / serve VM
  --standalone           Force "mcp" to boot its own dedicated VM
  --print-config         Print ready-to-paste MCP client JSON configuration
  --url <url>            Explicit live server MCP URL for "mcp --attach"
  --token <token>        Explicit Bearer token for "mcp --attach"
  --dry-run              Show diff on exit, never prompt to commit
  --auto-discard         Exit immediately without prompting; discard all changes
  -v, --version          Print version
  -h, --help             Show help
`;
function parseNetMode(val) {
    if (val === "none" || val === "local" || val === "full") {
        return val;
    }
    throw new Error(`Invalid --net value ${JSON.stringify(val)}. Expected "none", "local", or "full".`);
}
export function parseCliArgs(argv, cwd = process.cwd(), hostEnv = process.env) {
    let explicitInstanceName = false;
    const opts = {
        mode: "shell",
        vmAction: "list",
        background: false,
        discard: false,
        appAction: "run",
        cacheAction: "list",
        distro: "alpine",
        explicitDistro: false,
        netMode: "full",
        explicitNet: false,
        enableNet: true,
        mount: true,
        presets: [],
        useCache: true,
        rebuildCache: false,
        env: {},
        dryRun: false,
        autoDiscard: false,
        workdir: cwd,
        explicitWorkdir: false,
        desktop: false,
        system: false,
        skipDistro: false,
        desktopShortcut: true,
        attach: false,
        standalone: false,
        printConfig: false,
        noOpen: false,
        preferBrowser: false,
        forwards: [],
        showHelp: false,
        showVersion: false,
        doctorJson: false,
    };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === "--") {
            const rest = argv.slice(i + 1);
            if (rest.length > 0) {
                opts.command = rest;
            }
            break;
        }
        if (arg === "-h" || arg === "--help") {
            opts.showHelp = true;
            continue;
        }
        if (arg === "-v" || arg === "--version") {
            opts.showVersion = true;
            continue;
        }
        if (arg === "--json") {
            if (opts.mode !== "doctor") {
                throw new Error("--json is only supported by `vesyx doctor`.");
            }
            opts.doctorJson = true;
            continue;
        }
        if (arg === "-d" || arg === "--background") {
            opts.background = true;
            continue;
        }
        if (arg === "--discard") {
            opts.discard = true;
            continue;
        }
        if (arg === "--name" || arg.startsWith("--name=")) {
            const value = arg === "--name" ? argv[++i] : arg.slice("--name=".length);
            if (!value)
                throw new Error("Missing instance name for --name.");
            opts.instanceName = validateInstanceName(value);
            explicitInstanceName = true;
            continue;
        }
        if (arg === "--net") {
            const next = argv[i + 1];
            if (next === "none" || next === "local" || next === "full") {
                opts.netMode = next;
                i++;
            }
            else {
                opts.netMode = "full";
            }
            opts.explicitNet = true;
            opts.enableNet = opts.netMode !== "none";
            continue;
        }
        if (arg.startsWith("--net=")) {
            opts.netMode = parseNetMode(arg.slice("--net=".length));
            opts.explicitNet = true;
            opts.enableNet = opts.netMode !== "none";
            continue;
        }
        if (arg === "--no-net") {
            opts.netMode = "none";
            opts.explicitNet = true;
            opts.enableNet = false;
            continue;
        }
        if (arg === "--list-presets") {
            opts.mode = "presets";
            continue;
        }
        if (arg === "--no-cache") {
            opts.useCache = false;
            continue;
        }
        if (arg === "--rebuild-cache" || arg === "--refresh-cache") {
            opts.rebuildCache = true;
            continue;
        }
        if (arg === "--preset" || arg.startsWith("--preset=")) {
            const val = arg === "--preset" ? argv[++i] : arg.slice("--preset=".length);
            if (!val) {
                throw new Error("Missing preset name for --preset.");
            }
            opts.presets.push(val);
            continue;
        }
        if (arg === "--env" || arg.startsWith("--env=") || arg === "-e") {
            const val = arg === "--env" || arg === "-e" ? argv[++i] : arg.slice("--env=".length);
            if (!val) {
                throw new Error("Missing KEY or KEY=VAL argument for --env.");
            }
            const eq = val.indexOf("=");
            if (eq === -1) {
                const hostVal = hostEnv[val];
                if (hostVal !== undefined) {
                    opts.env[val] = hostVal;
                }
            }
            else {
                const key = val.slice(0, eq);
                if (!key)
                    throw new Error(`Invalid --env specification: ${val}`);
                opts.env[key] = val.slice(eq + 1);
            }
            continue;
        }
        if (arg === "--no-mount") {
            opts.mount = false;
            continue;
        }
        if (arg === "--dry-run") {
            opts.dryRun = true;
            continue;
        }
        if (arg === "--auto-discard") {
            opts.autoDiscard = true;
            continue;
        }
        if (arg === "--no-open") {
            opts.noOpen = true;
            continue;
        }
        if (arg === "--browser") {
            opts.preferBrowser = true;
            continue;
        }
        if (arg === "--desktop") {
            opts.desktop = true;
            continue;
        }
        if (arg === "--system") {
            opts.system = true;
            continue;
        }
        if (arg === "--skip-distro") {
            opts.skipDistro = true;
            continue;
        }
        if (arg === "--no-desktop-shortcut") {
            opts.desktopShortcut = false;
            continue;
        }
        if (arg === "--attach") {
            opts.attach = true;
            continue;
        }
        if (arg === "--standalone") {
            opts.standalone = true;
            continue;
        }
        if (arg === "--print-config") {
            opts.printConfig = true;
            continue;
        }
        if (arg === "--url" || arg.startsWith("--url=")) {
            const val = arg === "--url" ? argv[++i] : arg.slice("--url=".length);
            if (!val)
                throw new Error("Missing URL argument for --url.");
            opts.mcpUrl = val;
            continue;
        }
        if (arg === "--token" || arg.startsWith("--token=")) {
            const val = arg === "--token" ? argv[++i] : arg.slice("--token=".length);
            if (!val)
                throw new Error("Missing token argument for --token.");
            opts.mcpToken = val;
            continue;
        }
        if (arg === "--distro" || arg.startsWith("--distro=")) {
            const val = arg === "--distro" ? argv[++i] : arg.slice("--distro=".length);
            if (val !== "alpine" && val !== "debian") {
                throw new Error(`Invalid --distro value ${JSON.stringify(val ?? "")}. Expected "alpine" or "debian".`);
            }
            opts.distro = val;
            opts.explicitDistro = true;
            continue;
        }
        if (arg === "--cpus" ||
            arg.startsWith("--cpus=") ||
            arg === "--cores" ||
            arg.startsWith("--cores=")) {
            const flag = arg.startsWith("--cores") ? "--cores" : "--cpus";
            const val = arg === flag ? argv[++i] : arg.slice(flag.length + 1);
            if (!val) {
                throw new Error(`Missing integer argument for ${flag}.`);
            }
            opts.cpus = parseCpuCount(val);
            continue;
        }
        if (arg === "--memory" ||
            arg.startsWith("--memory=") ||
            arg === "--mem" ||
            arg.startsWith("--mem=") ||
            arg === "--ram" ||
            arg.startsWith("--ram=")) {
            const flag = arg.startsWith("--memory")
                ? "--memory"
                : arg.startsWith("--mem")
                    ? "--mem"
                    : "--ram";
            const val = arg === flag ? argv[++i] : arg.slice(flag.length + 1);
            if (!val) {
                throw new Error(`Missing size argument for ${flag} (e.g. 512m, 2g).`);
            }
            opts.memoryMiB = parseMemoryMiB(val);
            continue;
        }
        if (arg === "--workdir" ||
            arg.startsWith("--workdir=") ||
            arg === "--mount" ||
            arg.startsWith("--mount=")) {
            const flag = arg.startsWith("--mount") ? "--mount" : "--workdir";
            const val = arg === flag ? argv[++i] : arg.slice(flag.length + 1);
            if (!val) {
                throw new Error(`Missing path argument for ${flag}.`);
            }
            opts.workdir = path.resolve(cwd, val);
            opts.explicitWorkdir = true;
            continue;
        }
        if (arg === "--port" || arg.startsWith("--port=")) {
            const val = arg === "--port" ? argv[++i] : arg.slice("--port=".length);
            const port = Number(val);
            if (!Number.isInteger(port) || port < 0 || port > 65535) {
                throw new Error(`Invalid --port value: ${JSON.stringify(val ?? "")}`);
            }
            opts.port = port;
            continue;
        }
        if (arg === "--forward" || arg.startsWith("--forward=")) {
            const val = arg === "--forward" ? argv[++i] : arg.slice("--forward=".length);
            if (!val) {
                throw new Error("Missing HOST:GUEST argument for --forward.");
            }
            opts.forwards.push(parseForwardSpec(val));
            continue;
        }
        if (arg.startsWith("-")) {
            throw new Error(`Unknown option: ${arg}`);
        }
        // Subcommand dispatch (only when still in default shell mode)
        if (opts.mode === "shell") {
            if (arg === "vm") {
                opts.mode = "vm";
                const action = argv[i + 1];
                if (action && !action.startsWith("-")) {
                    if (!["start", "list", "status", "attach", "stop", "rm", "exec", "diff", "commit", "logs"].includes(action)) {
                        throw new Error(`Unknown vm action: ${action}`);
                    }
                    opts.vmAction = action;
                    i++;
                }
                if (opts.vmAction !== "start" && opts.vmAction !== "list") {
                    const name = argv[++i];
                    if (!name)
                        throw new Error(`Missing instance name for vm ${opts.vmAction}.`);
                    opts.instanceName = validateInstanceName(name);
                }
                continue;
            }
            if (arg === "app") {
                const appName = argv[++i];
                if (!appName || appName.startsWith("-")) {
                    throw new Error('Missing app name. Try: "vesyx app notes"');
                }
                opts.mode = "app";
                opts.appName = appName;
                const next = argv[i + 1];
                if (next === "install" || next === "uninstall") {
                    opts.appAction = next;
                    i++;
                }
                continue;
            }
            if (arg === "notes" || arg === "explorer") {
                opts.mode = "app";
                opts.appName = arg;
                const next = argv[i + 1];
                if (next === "install" || next === "uninstall") {
                    opts.appAction = next;
                    i++;
                }
                continue;
            }
            if (arg === "serve") {
                opts.mode = "serve";
                continue;
            }
            if (arg === "mcp") {
                opts.mode = "mcp";
                continue;
            }
            if (arg === "setup") {
                opts.mode = "setup";
                continue;
            }
            if (arg === "doctor") {
                opts.mode = "doctor";
                continue;
            }
            if (arg === "presets") {
                opts.mode = "presets";
                continue;
            }
            if (arg === "network" || arg === "net") {
                opts.mode = "network";
                opts.networkArgs = argv.slice(i + 1);
                break;
            }
            if (arg === "cache") {
                opts.mode = "cache";
                const next = argv[i + 1];
                if (next === "list" || next === "ls") {
                    opts.cacheAction = "list";
                    i++;
                }
                else if (next === "clear" || next === "clean" || next === "prune") {
                    opts.cacheAction = "clear";
                    i++;
                }
                continue;
            }
        }
        if (opts.mode === "vm" && opts.vmAction !== "start" && opts.vmAction !== "exec") {
            throw new Error(`Unexpected argument for vm ${opts.vmAction}: ${arg}`);
        }
        // Bare positional tokens treated as guest command to run
        opts.command = argv.slice(i);
        break;
    }
    if (!opts.mount && opts.explicitWorkdir) {
        throw new Error("Cannot combine --no-mount with --mount or --workdir.");
    }
    if (opts.mode === "doctor" && opts.command) {
        throw new Error("vesyx doctor does not accept a command.");
    }
    if ((opts.background || opts.instanceName) && opts.mode !== "shell" && opts.mode !== "vm") {
        throw new Error("--background and --name are supported only for shell VMs or vm start.");
    }
    if (opts.mode === "vm" && opts.vmAction !== "start" && (explicitInstanceName || opts.background)) {
        throw new Error("--name and --background are launch options; use the positional instance name for management commands.");
    }
    if (opts.discard && !(opts.mode === "vm" && opts.vmAction === "stop")) {
        throw new Error("--discard is only supported by vm stop.");
    }
    if (opts.mode === "vm" && opts.vmAction === "exec" && !opts.command?.length) {
        throw new Error("vm exec requires a command after --.");
    }
    if (opts.mode === "vm" && opts.vmAction !== "start" && opts.vmAction !== "exec" && opts.command) {
        throw new Error(`vm ${opts.vmAction} does not accept a guest command.`);
    }
    if ((opts.background || opts.instanceName || (opts.mode === "vm" && opts.vmAction === "start")) &&
        (opts.autoDiscard || opts.dryRun)) {
        throw new Error("Managed VMs use vm diff/commit/stop --discard, not --dry-run or --auto-discard.");
    }
    // Validate and apply preset defaults (explicit --distro always wins; the
    // network default is already wide open, so presets never change it)
    if (opts.presets.length > 0) {
        const resolved = resolvePresets(opts.presets);
        const merged = mergePresetConfigs(resolved, hostEnv);
        if (!opts.explicitDistro) {
            opts.distro = merged.recommendedDistro;
        }
        opts.env = { ...merged.forwardedEnv, ...opts.env };
    }
    return opts;
}
async function promptCommitDecision(workdir, changes) {
    if (!process.stdin.isTTY) {
        process.stderr.write("Non-interactive stdin; discarding changes.\n");
        return false;
    }
    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
    });
    try {
        while (true) {
            const answer = (await rl.question(`\nApply changes to ${workdir}? [y]es / [d]iff / [N]o: `))
                .trim()
                .toLowerCase();
            if (answer === "y" || answer === "yes") {
                return true;
            }
            if (answer === "" || answer === "n" || answer === "no") {
                return false;
            }
            if (answer === "d" || answer === "diff") {
                const diffText = formatChangesDiff(changes);
                process.stdout.write(`\n${diffText}\n`);
                continue;
            }
            process.stdout.write("Please answer [y]es, [d]iff, or [N]o.\n");
        }
    }
    finally {
        rl.close();
    }
}
async function runServeMode(opts, workdir, presets) {
    let resolveDone;
    const done = new Promise((resolve) => {
        resolveDone = resolve;
    });
    const overlay = workdir ? new OverlayFs(workdir) : undefined;
    const session = await startSessionWithPresets({
        distro: opts.distro,
        netMode: opts.netMode,
        cpus: opts.cpus,
        memoryMiB: opts.memoryMiB,
        fs: overlay,
        presets,
        env: opts.env,
        useCache: opts.useCache,
        rebuildCache: opts.rebuildCache,
    });
    const onSignal = () => resolveDone();
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    try {
        for (const spec of opts.forwards) {
            const fwd = await session.forward(spec.hostPort, spec.guestPort);
            process.stdout.write(`  Forward:  127.0.0.1:${fwd.hostPort} -> guest:${fwd.guestPort}\n`);
        }
        const server = await startControlServer({
            session,
            port: opts.port ?? 0,
            appName: "serve",
            registerSession: true,
            onShutdownRequested: () => resolveDone(),
        });
        process.stdout.write(`vesyx control server running (${opts.distro}, net=${opts.netMode}, ${session.cpus} CPU, ${session.memoryMiB} MiB RAM)\n` +
            `  API URL:  ${server.url}/__vesyx/status\n` +
            `  MCP URL:  ${server.mcpUrl} (or run "vesyx mcp --attach")\n` +
            `  Token:    ${server.token}\n` +
            `  Mount:    ${workdir ?? "(none — full filesystem isolation)"}\n` +
            `  Press Ctrl+C to stop.\n`);
        try {
            await done;
        }
        finally {
            await server.close();
        }
        return 0;
    }
    finally {
        process.off("SIGINT", onSignal);
        process.off("SIGTERM", onSignal);
        await session.stop();
    }
}
export const FULL_NETWORK_WARNING = "vesyx: warning: networking is wide open (--net=full): this VM can reach the internet,\n" +
    "        your LAN and services on this machine's loopback (via 10.0.2.2).\n" +
    "        Use --net=local or --no-net to restrict it, --net to silence this warning,\n" +
    '        or "vesyx network" for multi-VM private networks (docs/networking-guide.md).\n';
/** Warn on stderr when a VM boots with the implicit wide-open network default. */
export function warnIfImplicitFullNetwork(opts, env = process.env, write = (t) => process.stderr.write(t)) {
    if (opts.explicitNet || opts.netMode !== "full")
        return false;
    if (env.VESYX_NO_NET_WARNING && env.VESYX_NO_NET_WARNING !== "0")
        return false;
    write(FULL_NETWORK_WARNING);
    return true;
}
async function runMcpMode(opts, workdir, presets) {
    if (opts.printConfig) {
        const active = await readActiveSession();
        const standaloneArgs = ["mcp", "--standalone"];
        if (workdir)
            standaloneArgs.push("--mount", workdir);
        else
            standaloneArgs.push("--no-mount");
        if (opts.cpus !== undefined)
            standaloneArgs.push("--cpus", String(opts.cpus));
        if (opts.memoryMiB !== undefined) {
            standaloneArgs.push("--memory", `${opts.memoryMiB}m`);
        }
        const config = {
            mcpServers: {
                vesyx: opts.standalone
                    ? { command: "vesyx", args: standaloneArgs }
                    : { command: "vesyx", args: ["mcp", "--attach"] },
            },
            ...(active
                ? {
                    liveHttpEndpoint: {
                        url: active.mcpUrl,
                        headers: { Authorization: `Bearer ${active.token}` },
                    },
                }
                : {}),
        };
        process.stdout.write(`${JSON.stringify(config, null, 2)}\n`);
        return 0;
    }
    // Explicit --attach or --url: bridge stdio JSON-RPC directly to the live session
    if (opts.attach || opts.mcpUrl) {
        process.stderr.write(opts.mcpUrl
            ? `vesyx mcp: bridging stdio to ${opts.mcpUrl}\n`
            : "vesyx mcp: attaching stdio bridge to live vesyx session (~/.vesyx/session.json)\n");
        await runMcpBridge({ mcpUrl: opts.mcpUrl, token: opts.mcpToken });
        return 0;
    }
    // Auto-attach when no explicit --workdir/--no-mount/--standalone was requested
    // and a live Vesyx Notes / serve session is already running.
    if (!opts.standalone && !opts.explicitWorkdir && opts.mount) {
        const active = await readActiveSession();
        if (active) {
            process.stderr.write(`vesyx mcp: attached to live ${active.app} session at ${active.mcpUrl} (${active.workdir})\n`);
            await runMcpBridge({ mcpUrl: active.mcpUrl, token: active.token });
            return 0;
        }
    }
    warnIfImplicitFullNetwork(opts);
    const overlay = workdir ? new OverlayFs(workdir) : undefined;
    const session = await startSessionWithPresets({
        distro: opts.distro,
        netMode: opts.netMode,
        cpus: opts.cpus,
        memoryMiB: opts.memoryMiB,
        fs: overlay,
        presets,
        env: opts.env,
        useCache: opts.useCache,
        rebuildCache: opts.rebuildCache,
    });
    try {
        await runMcpServer(session);
        return 0;
    }
    finally {
        await session.stop();
    }
}
export async function runCli(argv, deps = {}) {
    if (argv[0] === "--instance-worker") {
        if (argv.length !== 2)
            throw new Error("Invalid instance worker arguments.");
        return runInstanceWorker(validateInstanceName(argv[1]));
    }
    let opts;
    try {
        opts = parseCliArgs(argv);
    }
    catch (err) {
        process.stderr.write(`vesyx: ${err instanceof Error ? err.message : String(err)}\nRun "vesyx --help" for usage.\n`);
        return 2;
    }
    if (opts.showHelp) {
        process.stdout.write(HELP_TEXT);
        return 0;
    }
    if (opts.showVersion) {
        process.stdout.write(`vesyx ${pkg.version}\n`);
        return 0;
    }
    if (opts.mode === "vm" && opts.vmAction !== "start") {
        try {
            return await runInstanceCommand(opts);
        }
        catch (err) {
            process.stderr.write(`vesyx: ${err instanceof Error ? err.message : String(err)}\n`);
            return 1;
        }
    }
    if (opts.mode === "network") {
        return await runNetworkCli(opts.networkArgs ?? []);
    }
    if (opts.mode === "doctor") {
        const report = await runDoctor();
        process.stdout.write(opts.doctorJson
            ? `${JSON.stringify(report, null, 2)}\n`
            : formatDoctorReport(report));
        return report.ok ? 0 : 1;
    }
    if (opts.mode === "presets") {
        process.stdout.write(formatPresetsList());
        return 0;
    }
    if (opts.mode === "cache") {
        const distroFilter = opts.explicitDistro ? opts.distro : undefined;
        if (opts.cacheAction === "clear") {
            const res = await clearLayerCache({ distro: distroFilter });
            const scope = distroFilter ? ` for ${distroFilter}` : "";
            if (res.removedLayers === 0) {
                process.stdout.write(`No cached preset layers found${scope}.\n`);
            }
            else {
                process.stdout.write(`Cleared ${res.removedLayers} cached layer${res.removedLayers === 1 ? "" : "s"}${scope} (reclaimed ${formatBytes(res.reclaimedBytes)}).\n`);
            }
            return 0;
        }
        const layers = await listCachedLayers({ distro: distroFilter });
        process.stdout.write(formatLayerCacheList(layers, defaultLayerCacheDir()));
        return 0;
    }
    // Core vesyx platform setup (pre-caches offline Linux VM without installing demo apps)
    if (opts.mode === "setup") {
        try {
            process.stdout.write("Setting up vesyx secure shell runtime...\n");
            const res = await runPlatformSetup({
                distro: opts.distro,
                skipDistro: opts.skipDistro,
            });
            process.stdout.write(`  Node.js:    ${res.nodeVersion}\n`);
            if (res.distroCached) {
                process.stdout.write(`  Linux VM:   Cached ${res.distro} image (${res.distroCached})\n`);
            }
            process.stdout.write("\nReady! Run `vesyx` to launch an ephemeral Linux shell.\n" +
                "To try the demo desktop app built on Vesyx, run: `vesyx app notes install`\n");
            return 0;
        }
        catch (err) {
            process.stderr.write(`vesyx: setup failed: ${err instanceof Error ? err.message : String(err)}\n`);
            return 1;
        }
    }
    // Separate demo app install / uninstall paths (do not require cwd validation)
    if (opts.mode === "app" && opts.appAction === "install") {
        if (opts.appName === "explorer") {
            try {
                const res = await installExplorerDesktopApp({
                    distro: opts.distro,
                    skipDistro: opts.skipDistro,
                    system: opts.system,
                    desktopShortcut: opts.desktopShortcut,
                    workdir: opts.explicitWorkdir ? opts.workdir : undefined,
                });
                process.stdout.write("Installed Vesyx Explorer desktop launcher.\n");
                for (const p of res.installedPaths)
                    process.stdout.write(`  Installed: ${p}\n`);
                process.stdout.write(`  Workdir: ${res.workdir}\n`);
                return 0;
            }
            catch (err) {
                process.stderr.write(`vesyx: app install failed: ${err instanceof Error ? err.message : String(err)}\n`);
                return 1;
            }
        }
        if (opts.appName !== "notes") {
            process.stderr.write(`vesyx: unknown app ${JSON.stringify(opts.appName)}. Available demo apps: notes, explorer\n`);
            return 2;
        }
        try {
            process.stdout.write("Installing Vesyx Notes (demo desktop app built on vesyx)...\n");
            const res = await installNotesDesktopApp({
                distro: opts.distro,
                skipDistro: opts.skipDistro,
                system: opts.system,
                desktopShortcut: opts.desktopShortcut,
                workdir: opts.explicitWorkdir ? opts.workdir : undefined,
            });
            if (res.distroCached) {
                process.stdout.write(`  Linux VM:   Cached ${opts.distro} image (${res.distroCached})\n`);
            }
            process.stdout.write(`  Notes dir:  ${res.notesDir}\n`);
            for (const p of res.installedPaths) {
                process.stdout.write(`  Installed:  ${p}\n`);
            }
            if (res.platform === "darwin") {
                process.stdout.write("\nDone! Open Vesyx Notes from ~/Applications (or Spotlight), or drag it to your Dock.\n");
            }
            else if (res.platform === "win32") {
                process.stdout.write("\nDone! Launch Vesyx Notes from the Start Menu or your Desktop shortcut.\n");
            }
            else {
                process.stdout.write("\nDone! Launch Vesyx Notes from your desktop application menu.\n");
            }
            return 0;
        }
        catch (err) {
            process.stderr.write(`vesyx: app install failed: ${err instanceof Error ? err.message : String(err)}\n`);
            return 1;
        }
    }
    if (opts.mode === "app" && opts.appAction === "uninstall") {
        if (opts.appName === "explorer") {
            try {
                const removed = await uninstallExplorerDesktopApp({ system: opts.system });
                for (const p of removed)
                    process.stdout.write(`Removed: ${p}\n`);
                process.stdout.write("Explorer launcher removed (if installed). Your files were left untouched.\n");
                return 0;
            }
            catch (err) {
                process.stderr.write(`vesyx: app uninstall failed: ${err instanceof Error ? err.message : String(err)}\n`);
                return 1;
            }
        }
        if (opts.appName !== "notes") {
            process.stderr.write(`vesyx: unknown app ${JSON.stringify(opts.appName)}. Available demo apps: notes, explorer\n`);
            return 2;
        }
        try {
            const removed = await uninstallNotesDesktopApp({ system: opts.system });
            if (removed.length === 0) {
                process.stdout.write("No installed Vesyx Notes desktop launcher found.\n");
            }
            else {
                for (const p of removed) {
                    process.stdout.write(`Removed: ${p}\n`);
                }
                process.stdout.write("Your notes folder was left untouched.\n");
            }
            return 0;
        }
        catch (err) {
            process.stderr.write(`vesyx: app uninstall failed: ${err instanceof Error ? err.message : String(err)}\n`);
            return 1;
        }
    }
    // Resolve optional mounted host directory (undefined when --no-mount is set)
    let workdir;
    if (opts.mount) {
        workdir =
            opts.mode === "app" && opts.desktop && !opts.explicitWorkdir
                ? opts.appName === "explorer"
                    ? await ensureDefaultExplorerDir()
                    : await ensureDefaultNotesDir()
                : path.resolve(opts.workdir);
        try {
            const stat = await fsp.stat(workdir);
            if (!stat.isDirectory()) {
                process.stderr.write(`vesyx: mount path is not a directory: ${workdir}\n`);
                return 1;
            }
        }
        catch (err) {
            process.stderr.write(`vesyx: cannot access mount path ${workdir}: ${err instanceof Error ? err.message : String(err)}\n`);
            return 1;
        }
    }
    // Built-in apps
    if (opts.mode === "app") {
        if (opts.appName === "notes" || opts.appName === "explorer") {
            if (!workdir) {
                process.stderr.write("vesyx: apps require a mounted directory (do not pass --no-mount)\n");
                return 2;
            }
            try {
                return await (opts.appName === "explorer" ? runExplorerAppCli : runNotesAppCli)({
                    workdir,
                    distro: opts.distro,
                    // Built-in apps stay offline unless networking is requested explicitly.
                    netMode: opts.explicitNet ? opts.netMode : "none",
                    cpus: opts.cpus,
                    memoryMiB: opts.memoryMiB,
                    port: opts.port,
                    noOpen: opts.noOpen,
                    preferBrowser: opts.preferBrowser,
                });
            }
            catch (err) {
                process.stderr.write(`vesyx: app error: ${err instanceof Error ? err.message : String(err)}\n`);
                return 1;
            }
        }
        process.stderr.write(`vesyx: unknown app ${JSON.stringify(opts.appName)}. Available demo apps: notes, explorer\n`);
        return 2;
    }
    const resolvedPresets = opts.presets.length > 0 ? resolvePresets(opts.presets) : [];
    const mergedPresets = mergePresetConfigs(resolvedPresets);
    if (opts.mode === "vm" || (opts.mode === "shell" && (opts.background || opts.instanceName))) {
        try {
            opts.workdir = workdir ?? process.cwd();
            if (opts.mode === "vm")
                return await runInstanceCommand(opts);
            const record = await startInstance(opts);
            process.stdout.write(`${record.name}\n`);
            if (opts.background)
                return 0;
            return await attachConsole({ url: record.url, token: record.token });
        }
        catch (err) {
            process.stderr.write(`vesyx: instance error: ${err instanceof Error ? err.message : String(err)}\n`);
            return 1;
        }
    }
    if (opts.mode === "serve") {
        warnIfImplicitFullNetwork(opts);
        try {
            return await runServeMode(opts, workdir, resolvedPresets);
        }
        catch (err) {
            process.stderr.write(`vesyx: serve error: ${err instanceof Error ? err.message : String(err)}\n`);
            return 1;
        }
    }
    if (opts.mode === "mcp") {
        try {
            return await runMcpMode(opts, workdir, resolvedPresets);
        }
        catch (err) {
            process.stderr.write(`vesyx: mcp error: ${err instanceof Error ? err.message : String(err)}\n`);
            return 1;
        }
    }
    // Standard interactive / command shell mode
    const overlay = workdir ? new OverlayFs(workdir) : undefined;
    const backend = deps.backend ?? new UnkernelBackend();
    const effectiveCommand = opts.command && opts.command.length > 0
        ? opts.command
        : mergedPresets.defaultCommand;
    warnIfImplicitFullNetwork(opts);
    let exitCode;
    try {
        exitCode = await backend.run({
            distro: opts.distro,
            netMode: opts.netMode,
            enableNet: opts.enableNet,
            cpus: opts.cpus,
            memoryMiB: opts.memoryMiB,
            fs: overlay,
            command: effectiveCommand,
            forwards: opts.forwards.length > 0 ? opts.forwards : undefined,
            presets: resolvedPresets.length > 0 ? resolvedPresets : undefined,
            env: Object.keys(opts.env).length > 0 ? opts.env : undefined,
            useCache: opts.useCache,
            rebuildCache: opts.rebuildCache,
        });
    }
    catch (err) {
        process.stderr.write(`vesyx: sandbox error: ${err instanceof Error ? err.message : String(err)}\n`);
        return 1;
    }
    if (opts.autoDiscard || !overlay || !workdir) {
        return exitCode;
    }
    const changes = await overlay.collectChanges();
    if (changes.length === 0) {
        process.stdout.write("\nNo changes made.\n");
        return exitCode;
    }
    process.stdout.write(`\n${formatSummary(changes)}\n`);
    const conflicts = await overlay.detectHostConflicts(changes);
    if (conflicts.length > 0) {
        process.stderr.write(`\nWarning: ${conflicts.length} file(s) changed externally on host during this session:\n` +
            conflicts.map((c) => `  ! ${c.path}: ${c.reason}`).join("\n") +
            "\n");
    }
    if (opts.dryRun) {
        const diffText = formatChangesDiff(changes);
        if (diffText) {
            process.stdout.write(`\n${diffText}\n`);
        }
        process.stdout.write("\nDry run: no changes were written to disk.\n");
        return exitCode;
    }
    const shouldApply = await promptCommitDecision(workdir, changes);
    if (!shouldApply) {
        process.stdout.write("Discarded all changes.\n");
        return exitCode;
    }
    try {
        const result = conflicts.length > 0
            ? await commitChanges(workdir, changes)
            : await commitOverlay(overlay);
        process.stdout.write(`Committed ${result.applied} change${result.applied === 1 ? "" : "s"} to ${workdir} ` +
            `(+${result.added} ~${result.modified} -${result.deleted}).\n`);
        return exitCode;
    }
    catch (err) {
        if (err instanceof SecurityError || err instanceof ConflictError) {
            process.stderr.write(`\nvesyx: COMMIT ABORTED — host disk untouched:\n  ${err.message}\n`);
            return 1;
        }
        process.stderr.write(`\nvesyx: failed to commit changes: ${err instanceof Error ? err.message : String(err)}\n`);
        return 1;
    }
}
function isMainModule() {
    try {
        if (sea.isSea())
            return true;
    }
    catch {
        // Ignore outside SEA
    }
    const entry = process.argv[1];
    if (!entry)
        return false;
    try {
        const entryReal = fs.realpathSync(path.resolve(entry));
        const selfReal = fs.realpathSync(fileURLToPath(import.meta.url));
        return entryReal === selfReal;
    }
    catch {
        try {
            return (path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url)));
        }
        catch {
            return false;
        }
    }
}
if (isMainModule()) {
    runCli(process.argv.slice(2))
        .then((code) => {
        process.exit(code);
    })
        .catch((err) => {
        process.stderr.write(`vesyx: fatal error: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
        process.exit(1);
    });
}
//# sourceMappingURL=cli.js.map