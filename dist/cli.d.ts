#!/usr/bin/env node
import { type ForwardSpec } from "./backend/forward.js";
import type { DistroName, NetworkMode, SandboxBackend } from "./backend/types.js";
export type CliMode = "shell" | "app" | "serve" | "mcp" | "setup" | "presets" | "vm" | "cache" | "network" | "doctor";
export type VmAction = "start" | "list" | "status" | "attach" | "stop" | "rm" | "exec" | "diff" | "commit" | "logs";
export type AppAction = "run" | "install" | "uninstall";
export type CacheAction = "list" | "clear";
export interface CliOptions {
    mode: CliMode;
    vmAction: VmAction;
    instanceName?: string;
    background: boolean;
    discard: boolean;
    appName?: string;
    appAction: AppAction;
    cacheAction: CacheAction;
    distro: DistroName;
    explicitDistro: boolean;
    /** Number of virtual CPU cores (1..16, default 1) */
    cpus?: number;
    /** Fixed guest RAM in MiB (64..4096, default 2048) */
    memoryMiB?: number;
    /** Network mode: "full" (default, wide open) | "local" (host loopback only) | "none" (no network) */
    netMode: NetworkMode;
    /** True when --net/--no-net was passed (the wide-open default warning is suppressed). */
    explicitNet: boolean;
    /** Convenience boolean: true when netMode !== "none" */
    enableNet: boolean;
    /** Whether to mount a host directory at /work (false when --no-mount is set) */
    mount: boolean;
    /** Selected premade launch preset names/aliases */
    presets: string[];
    /** Enable Docker-style distro-aware preset layer caching (defaults to true) */
    useCache: boolean;
    /** Force rebuilding cached preset layers from scratch */
    rebuildCache: boolean;
    /** Explicit KEY=VAL environment variables to pass into the guest */
    env: Record<string, string>;
    dryRun: boolean;
    autoDiscard: boolean;
    workdir: string;
    explicitWorkdir: boolean;
    desktop: boolean;
    system: boolean;
    skipDistro: boolean;
    desktopShortcut: boolean;
    attach: boolean;
    standalone: boolean;
    printConfig: boolean;
    mcpUrl?: string;
    mcpToken?: string;
    port?: number;
    noOpen: boolean;
    preferBrowser: boolean;
    forwards: ForwardSpec[];
    showHelp: boolean;
    showVersion: boolean;
    command?: string[];
    /** Arguments after "vesyx network" (handled by runNetworkCli). */
    networkArgs?: string[];
    doctorJson: boolean;
}
export declare const HELP_TEXT = "Usage:\n  vesyx [options] [-- <command...>]\n  vesyx setup [options]                   Optional: pre-cache Linux image for offline use\n  vesyx presets                           List all premade launch presets (--preset)\n  vesyx cache [list|clear] [options]      Inspect or clear cached preset layers (per distro)\n  vesyx doctor [--json]                   Check runtime prerequisites and local capabilities\n  vesyx serve [options]                   Run a warm sandbox with Local Control HTTP/MCP API\n  vesyx mcp [options]                     Run Vesyx MCP server (auto-attaches or standalone)\n  vesyx vm start [--name <name>] [options] Start a detached VM (generated name if omitted)\n  vesyx vm list                          List managed instances and states\n  vesyx vm status|attach|stop|rm <name>    Inspect, reconnect, stop or remove an instance\n  vesyx vm exec <name> -- <command...>    Execute a command inside a running instance\n  vesyx vm diff|commit|logs <name>        Review/save mounted changes or replay console output\n  vesyx network <validate|check|up> [file] Run multiple VMs on managed private networks\n                                           (see \"vesyx network --help\")\n\nDemo App (separate installer built on top of Vesyx):\n  vesyx app notes [options]               Run the sandboxed Note Taker demo app\n  vesyx app notes install [options]       Install the Vesyx Notes desktop app icon/launcher\n  vesyx app notes uninstall [options]     Remove the Vesyx Notes desktop app icon/launcher\n  vesyx notes [install|uninstall]         Shorthand for \"vesyx app notes ...\"\n  vesyx app explorer [options]            Run the sandboxed file explorer demo\n  vesyx app explorer install [options]    Install desktop icon/launcher\n  vesyx app explorer uninstall [options]  Remove desktop icon/launcher only\n  vesyx explorer [install|uninstall]      Shorthand for \"vesyx app explorer ...\"\n\nMissing Linux images are downloaded automatically on first launch.\n\nOptions:\n  -d, --background       Start a managed shell VM detached from this terminal\n  --name <name>          Name a managed VM (without -d, attach immediately)\n  --discard              Explicitly discard pending changes when using \"vm stop\"\n                         In \"vm attach\", press Ctrl+] to detach without stopping the VM\n  --preset <name>        Premade launch config with auto-installed tools (repeatable/comma-separated):\n                         claude | codex | copilot | antigravity | opencode | powershell | node | python | dev\n  --list-presets         Print all available premade launch presets and exit\n  --no-cache             Disable preset layer caching (install freshly in RAM without reading/writing cache)\n  --rebuild-cache        Force rebuild cached preset layers for the selected distro (--refresh-cache)\n  --env <KEY[=VAL]>      Pass an env var into the guest (omit =VAL to forward from host; repeatable)\n  --distro <name>        Guest Linux distro: alpine (default) | debian\n  --cpus <n>             Virtual CPU cores: 1..16 (default: 1; alias: --cores)\n  --memory <size>        Guest RAM: 64m..4g, e.g. 512m, 2g, 3072 (default: 2048 MiB; aliases: --mem, --ram)\n  --mount <path>         Host directory to mount at /work (default: current directory)\n  --workdir <path>       Alias for --mount <path>\n  --no-mount             Do not mount any host directory (full filesystem isolation)\n  --net[=<mode>]         Networking mode: full (default, wide open) | local (host 10.0.2.2 only) | none\n                         Bare \"--net\" is shorthand for \"--net=full\"; pass --net to hide the warning\n  --no-net               Shorthand for --net=none (no network interface at all)\n  --forward <host:guest> Forward 127.0.0.1:<host> to guest:<guest> over vsock (repeatable)\n  --port <port>          Host port for apps or \"serve\" (notes: 4321, explorer: 4322)\n  --desktop              Use ~/Documents/Vesyx Notes or Vesyx Explorer if no --mount\n  --browser              Open in default browser instead of native app window (for PWA install)\n  --no-open              Do not auto-open the native demo app window\n  --system               Install/uninstall macOS .app in /Applications (default ~/Applications)\n  --skip-distro          Skip pre-caching Linux distro image during setup/install\n  --no-desktop-shortcut  Skip Desktop shortcut on Windows during app install\n  --attach               Attach \"mcp\" to a live running vesyx app / serve VM\n  --standalone           Force \"mcp\" to boot its own dedicated VM\n  --print-config         Print ready-to-paste MCP client JSON configuration\n  --url <url>            Explicit live server MCP URL for \"mcp --attach\"\n  --token <token>        Explicit Bearer token for \"mcp --attach\"\n  --dry-run              Show diff on exit, never prompt to commit\n  --auto-discard         Exit immediately without prompting; discard all changes\n  -v, --version          Print version\n  -h, --help             Show help\n";
export declare function parseCliArgs(argv: string[], cwd?: string, hostEnv?: NodeJS.ProcessEnv): CliOptions;
export declare const FULL_NETWORK_WARNING: string;
/** Warn on stderr when a VM boots with the implicit wide-open network default. */
export declare function warnIfImplicitFullNetwork(opts: Pick<CliOptions, "netMode" | "explicitNet">, env?: NodeJS.ProcessEnv, write?: (text: string) => void): boolean;
export declare function runCli(argv: string[], deps?: {
    backend?: SandboxBackend;
}): Promise<number>;
