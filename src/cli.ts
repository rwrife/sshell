#!/usr/bin/env node
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import readline from "node:readline/promises";
import sea from "node:sea";
import { fileURLToPath } from "node:url";
import pkg from "../package.json" with { type: "json" };
import type { DistroName, SandboxBackend } from "./backend/types.js";
import { UnkernelBackend } from "./backend/unkernel.js";
import { commitChanges, SecurityError } from "./fs/commit.js";
import { formatChangesDiff, formatSummary } from "./fs/diff.js";
import { OverlayFs, type FsChange } from "./fs/overlay-fs.js";

export interface CliOptions {
  distro: DistroName;
  enableNet: boolean;
  dryRun: boolean;
  autoDiscard: boolean;
  workdir: string;
  showHelp: boolean;
  showVersion: boolean;
  command?: string[];
}

export const HELP_TEXT = `Usage: sshell [options] [-- <command...>]

Options:
  --distro <name>     Guest Linux distro: alpine (default) | debian
  --net               Enable host networking inside the sandbox (off by default)
  --dry-run           Show diff on exit, never prompt to commit
  --auto-discard      Exit immediately without prompting; discard all changes
  --workdir <path>    Host directory to mount (defaults to current working directory)
  -v, --version       Print version
  -h, --help          Show help
`;

export function parseCliArgs(
  argv: string[],
  cwd: string = process.cwd(),
): CliOptions {
  const opts: CliOptions = {
    distro: "alpine",
    enableNet: false,
    dryRun: false,
    autoDiscard: false,
    workdir: cwd,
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
      continue;
    }

    if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    }

    // Bare positional tokens treated as command to run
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

  const workdir = path.resolve(opts.workdir);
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

  const overlay = new OverlayFs(workdir);
  const backend = deps.backend ?? new UnkernelBackend();

  let exitCode: number;
  try {
    exitCode = await backend.run({
      distro: opts.distro,
      enableNet: opts.enableNet,
      fs: overlay,
      command: opts.command,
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
    const result = await commitChanges(workdir, changes);
    process.stdout.write(
      `Committed ${result.applied} change${result.applied === 1 ? "" : "s"} to ${workdir} ` +
        `(+${result.added} ~${result.modified} -${result.deleted}).\n`,
    );
    return exitCode;
  } catch (err) {
    if (err instanceof SecurityError) {
      process.stderr.write(
        `\nsshell: SECURITY ERROR — commit aborted, host disk untouched:\n  ${err.message}\n`,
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
      return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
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
