#!/usr/bin/env node
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import readline from "node:readline/promises";
import sea from "node:sea";
import { fileURLToPath } from "node:url";
import pkg from "../package.json" with { type: "json" };
import {
  ensureDefaultNotesDir,
  runNotesAppCli,
} from "./apps/notes/index.js";
import { parseForwardSpec, type ForwardSpec } from "./backend/forward.js";
import { SandboxSession } from "./backend/session.js";
import type { DistroName, SandboxBackend } from "./backend/types.js";
import { UnkernelBackend } from "./backend/unkernel.js";
import { runMcpServer } from "./control/mcp.js";
import { startControlServer } from "./control/server.js";
import {
  commitChanges,
  commitOverlay,
  ConflictError,
  SecurityError,
} from "./fs/commit.js";
import { formatChangesDiff, formatSummary } from "./fs/diff.js";
import { OverlayFs, type FsChange } from "./fs/overlay-fs.js";
import { runSetup, runUninstall } from "./setup/install.js";

export type CliMode = "shell" | "app" | "serve" | "mcp" | "setup" | "uninstall";

export interface CliOptions {
  mode: CliMode;
  appName?: string;
  distro: DistroName;
  enableNet: boolean;
  dryRun: boolean;
  autoDiscard: boolean;
  workdir: string;
  explicitWorkdir: boolean;
  desktop: boolean;
  system: boolean;
  skipDistro: boolean;
  desktopShortcut: boolean;
  port?: number;
  noOpen: boolean;
  preferBrowser: boolean;
  forwards: ForwardSpec[];
  showHelp: boolean;
  showVersion: boolean;
  command?: string[];
}

export const HELP_TEXT = `Usage:
  sshell [options] [-- <command...>]
  sshell notes [options]         Launch the sandboxed Note Taker desktop UX
  sshell app notes [options]     Alias for "sshell notes"
  sshell setup [options]         Install desktop icon/launcher & pre-cache Linux VM
  sshell uninstall [options]     Remove desktop icon/launcher installed by setup
  sshell serve [options]         Run a warm sandbox with Local Control HTTP API
  sshell mcp [options]           Run sshell as a stdio MCP server for AI agents

Options:
  --distro <name>        Guest Linux distro: alpine (default) | debian
  --net                  Enable host networking inside the sandbox (off by default)
  --forward <host:guest> Forward 127.0.0.1:<host> to guest:<guest> over vsock (repeatable)
  --port <port>          Host port for "notes" or "serve" (notes defaults to 4321)
  --desktop              Desktop launch mode (uses ~/Documents/SShell Notes if no --workdir)
  --browser              Open in default browser instead of native app window (for PWA install)
  --no-open              Do not auto-open the native app window for "notes"
  --system               Install/uninstall macOS .app in /Applications (default ~/Applications)
  --skip-distro          Skip pre-caching Linux distro image during "setup"
  --no-desktop-shortcut  Skip Desktop shortcut on Windows during "setup"
  --dry-run              Show diff on exit, never prompt to commit
  --auto-discard         Exit immediately without prompting; discard all changes
  --workdir <path>       Host directory to mount (defaults to current working directory)
  -v, --version          Print version
  -h, --help             Show help
`;

export function parseCliArgs(
  argv: string[],
  cwd: string = process.cwd(),
): CliOptions {
  const opts: CliOptions = {
    mode: "shell",
    distro: "alpine",
    enableNet: false,
    dryRun: false,
    autoDiscard: false,
    workdir: cwd,
    explicitWorkdir: false,
    desktop: false,
    system: false,
    skipDistro: false,
    desktopShortcut: true,
    noOpen: false,
    preferBrowser: false,
    forwards: [],
    showHelp: false,
    showVersion: false,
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

    if (arg === "--net") {
      opts.enableNet = true;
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

    if (arg === "--distro" || arg.startsWith("--distro=")) {
      const val =
        arg === "--distro" ? argv[++i] : arg.slice("--distro=".length);
      if (val !== "alpine" && val !== "debian") {
        throw new Error(
          `Invalid --distro value ${JSON.stringify(val ?? "")}. Expected "alpine" or "debian".`,
        );
      }
      opts.distro = val;
      continue;
    }

    if (arg === "--workdir" || arg.startsWith("--workdir=")) {
      const val =
        arg === "--workdir" ? argv[++i] : arg.slice("--workdir=".length);
      if (!val) {
        throw new Error("Missing path argument for --workdir.");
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
      const val =
        arg === "--forward" ? argv[++i] : arg.slice("--forward=".length);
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
      if (arg === "app") {
        const appName = argv[++i];
        if (!appName || appName.startsWith("-")) {
          throw new Error('Missing app name. Try: "sshell app notes"');
        }
        opts.mode = "app";
        opts.appName = appName;
        continue;
      }
      if (arg === "notes") {
        opts.mode = "app";
        opts.appName = "notes";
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
      if (arg === "uninstall") {
        opts.mode = "uninstall";
        continue;
      }
    }

    // Bare positional tokens treated as guest command to run
    opts.command = argv.slice(i);
    break;
  }

  return opts;
}

async function promptCommitDecision(
  workdir: string,
  changes: FsChange[],
): Promise<boolean> {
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
      const answer = (
        await rl.question(
          `\nApply changes to ${workdir}? [y]es / [d]iff / [N]o: `,
        )
      )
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
  } finally {
    rl.close();
  }
}

async function runServeMode(opts: CliOptions, workdir: string): Promise<number> {
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const overlay = new OverlayFs(workdir);
  const session = await SandboxSession.start({
    distro: opts.distro,
    enableNet: opts.enableNet,
    fs: overlay,
  });

  const onSignal = (): void => resolveDone();
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  try {
    for (const spec of opts.forwards) {
      const fwd = await session.forward(spec.hostPort, spec.guestPort);
      process.stdout.write(
        `  Forward:  127.0.0.1:${fwd.hostPort} -> guest:${fwd.guestPort}\n`,
      );
    }

    const server = await startControlServer({
      session,
      port: opts.port ?? 0,
      onShutdownRequested: () => resolveDone(),
    });

    process.stdout.write(
      `sshell control server running (${opts.distro}, ${opts.enableNet ? "net on" : "offline"})\n` +
        `  API URL:  ${server.url}/__sshell/status\n` +
        `  Token:    ${server.token}\n` +
        `  Workdir:  ${workdir}\n` +
        `  Press Ctrl+C to stop.\n`,
    );

    try {
      await done;
    } finally {
      await server.close();
    }
    return 0;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await session.stop();
  }
}

async function runMcpMode(opts: CliOptions, workdir: string): Promise<number> {
  const overlay = new OverlayFs(workdir);
  const session = await SandboxSession.start({
    distro: opts.distro,
    enableNet: opts.enableNet,
    fs: overlay,
  });
  try {
    await runMcpServer(session);
    return 0;
  } finally {
    await session.stop();
  }
}

export async function runCli(
  argv: string[],
  deps: { backend?: SandboxBackend } = {},
): Promise<number> {
  let opts: CliOptions;
  try {
    opts = parseCliArgs(argv);
  } catch (err) {
    process.stderr.write(
      `sshell: ${err instanceof Error ? err.message : String(err)}\nRun "sshell --help" for usage.\n`,
    );
    return 2;
  }

  if (opts.showHelp) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  if (opts.showVersion) {
    process.stdout.write(`sshell ${pkg.version}\n`);
    return 0;
  }

  // Setup & Uninstall subcommands (do not require cwd validation)
  if (opts.mode === "setup") {
    try {
      process.stdout.write("Setting up sshell and SShell Notes desktop app...\n");
      const res = await runSetup({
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
        process.stdout.write(
          "\nDone! Open SShell Notes from ~/Applications (or Spotlight), or drag it to your Dock.\n",
        );
      } else if (res.platform === "win32") {
        process.stdout.write(
          "\nDone! Launch SShell Notes from the Start Menu or your Desktop shortcut.\n",
        );
      } else {
        process.stdout.write(
          "\nDone! Launch SShell Notes from your desktop application menu.\n",
        );
      }
      return 0;
    } catch (err) {
      process.stderr.write(
        `sshell: setup failed: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      return 1;
    }
  }

  if (opts.mode === "uninstall") {
    try {
      const removed = await runUninstall({ system: opts.system });
      if (removed.length === 0) {
        process.stdout.write("No installed SShell Notes desktop launcher found.\n");
      } else {
        for (const p of removed) {
          process.stdout.write(`Removed: ${p}\n`);
        }
        process.stdout.write("Your notes folder was left untouched.\n");
      }
      return 0;
    } catch (err) {
      process.stderr.write(
        `sshell: uninstall failed: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      return 1;
    }
  }

  // In --desktop app mode with no explicit --workdir, auto-create and use
  // ~/Documents/SShell Notes so launching from a desktop icon works cleanly.
  const workdir =
    opts.mode === "app" && opts.desktop && !opts.explicitWorkdir
      ? await ensureDefaultNotesDir()
      : path.resolve(opts.workdir);
  try {
    const stat = await fsp.stat(workdir);
    if (!stat.isDirectory()) {
      process.stderr.write(`sshell: workdir is not a directory: ${workdir}\n`);
      return 1;
    }
  } catch (err) {
    process.stderr.write(
      `sshell: cannot access workdir ${workdir}: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return 1;
  }

  // Built-in apps
  if (opts.mode === "app") {
    if (opts.appName === "notes") {
      try {
        return await runNotesAppCli({
          workdir,
          distro: opts.distro,
          enableNet: opts.enableNet,
          port: opts.port,
          noOpen: opts.noOpen,
          preferBrowser: opts.preferBrowser,
        });
      } catch (err) {
        process.stderr.write(
          `sshell: app error: ${err instanceof Error ? err.message : String(err)}\n`,
        );
        return 1;
      }
    }
    process.stderr.write(
      `sshell: unknown app ${JSON.stringify(opts.appName)}. Available apps: notes\n`,
    );
    return 2;
  }

  if (opts.mode === "serve") {
    try {
      return await runServeMode(opts, workdir);
    } catch (err) {
      process.stderr.write(
        `sshell: serve error: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      return 1;
    }
  }

  if (opts.mode === "mcp") {
    try {
      return await runMcpMode(opts, workdir);
    } catch (err) {
      process.stderr.write(
        `sshell: mcp error: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      return 1;
    }
  }

  // Standard interactive / command shell mode
  const overlay = new OverlayFs(workdir);
  const backend = deps.backend ?? new UnkernelBackend();

  let exitCode: number;
  try {
    exitCode = await backend.run({
      distro: opts.distro,
      enableNet: opts.enableNet,
      fs: overlay,
      command: opts.command,
      forwards: opts.forwards.length > 0 ? opts.forwards : undefined,
    });
  } catch (err) {
    process.stderr.write(
      `sshell: sandbox error: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return 1;
  }

  if (opts.autoDiscard) {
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
    process.stderr.write(
      `\nWarning: ${conflicts.length} file(s) changed externally on host during this session:\n` +
        conflicts.map((c) => `  ! ${c.path}: ${c.reason}`).join("\n") +
        "\n",
    );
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
    const result =
      conflicts.length > 0
        ? await commitChanges(workdir, changes)
        : await commitOverlay(overlay);
    process.stdout.write(
      `Committed ${result.applied} change${result.applied === 1 ? "" : "s"} to ${workdir} ` +
        `(+${result.added} ~${result.modified} -${result.deleted}).\n`,
    );
    return exitCode;
  } catch (err) {
    if (err instanceof SecurityError || err instanceof ConflictError) {
      process.stderr.write(
        `\nsshell: COMMIT ABORTED — host disk untouched:\n  ${err.message}\n`,
      );
      return 1;
    }
    process.stderr.write(
      `\nsshell: failed to commit changes: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return 1;
  }
}

function isMainModule(): boolean {
  try {
    if (sea.isSea()) return true;
  } catch {
    // Ignore outside SEA
  }
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const entryReal = fs.realpathSync(path.resolve(entry));
    const selfReal = fs.realpathSync(fileURLToPath(import.meta.url));
    return entryReal === selfReal;
  } catch {
    try {
      return (
        path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url))
      );
    } catch {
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
      process.stderr.write(
        `sshell: fatal error: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`,
      );
      process.exit(1);
    });
}
