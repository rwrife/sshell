import fsp from "node:fs/promises";
import path from "node:path";
import { getTerminalSize, wirePtyToHost } from "../utils/tty.js";
import { parseNetworkConfig, NetworkConfigError } from "./config.js";
import { NetworkGroup } from "./group.js";
import { NetworkPolicy } from "./policy.js";
export const DEFAULT_NETWORK_FILE = "sshell.network.json";
export const NETWORK_HELP_TEXT = `Usage:
  sshell network validate [file]           Validate a manifest and print the compiled topology
  sshell network check [file] --from <svc|host> <target> --port <n>
                                           Explain whether a connection would be allowed
  sshell network up [file] [--shell <svc>] [--verbose]
                                           Boot every service and enforce the manifest

[file] defaults to ./${DEFAULT_NETWORK_FILE}

check targets (exactly one):
  --to <svc>       Another service (or, with --from host, a published service)
  --to-host        The host's loopback (host.sshell.internal / 10.0.2.2)
  --to-ip <ipv4>   An external address
  --to-dns <name>  An external DNS name (as matched by "dns" endpoint rules)

up options:
  --shell <svc>    Open an interactive shell in <svc>; the group stops when it exits
  --verbose        Log every allowed connection/lookup (denials are always logged)

See docs/networking-guide.md for manifest examples.
`;
export function parseNetworkArgs(argv) {
    const out = {
        action: "help",
        file: DEFAULT_NETWORK_FILE,
        toHost: false,
        verbose: false,
    };
    const positional = [];
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        const [flag, inline] = arg.startsWith("--") && arg.includes("=")
            ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)]
            : [arg, undefined];
        const value = () => {
            const v = inline ?? argv[++i];
            if (v === undefined || (inline === undefined && v.startsWith("--"))) {
                throw new Error(`Missing value for ${flag}`);
            }
            return v;
        };
        switch (flag) {
            case "-h":
            case "--help":
                out.action = "help";
                return out;
            case "--from":
                out.from = value();
                break;
            case "--to":
                out.to = value();
                break;
            case "--to-host":
                out.toHost = true;
                break;
            case "--to-ip":
                out.toIp = value();
                break;
            case "--to-dns":
                out.toDns = value();
                break;
            case "--port":
            case "--tcp": {
                const raw = value();
                const port = Number(raw);
                if (!Number.isInteger(port) || port < 1 || port > 65535) {
                    throw new Error(`Invalid ${flag} value ${JSON.stringify(raw)}`);
                }
                out.port = port;
                break;
            }
            case "--shell":
                out.shell = value();
                break;
            case "--verbose":
                out.verbose = true;
                break;
            default:
                if (arg.startsWith("-"))
                    throw new Error(`Unknown network option: ${arg}`);
                positional.push(arg);
        }
    }
    const [action, file, extra] = positional;
    if (action === undefined)
        return out;
    if (action !== "validate" && action !== "check" && action !== "up") {
        throw new Error(`Unknown network action ${JSON.stringify(action)}. Expected validate, check or up.`);
    }
    if (extra !== undefined)
        throw new Error(`Unexpected argument: ${extra}`);
    out.action = action;
    if (file)
        out.file = file;
    return out;
}
async function loadPolicy(file) {
    const text = await fsp.readFile(file, "utf8").catch((err) => {
        throw new Error(err.code === "ENOENT"
            ? `manifest not found: ${file}`
            : `cannot read ${file}: ${err.message}`);
    });
    return new NetworkPolicy(parseNetworkConfig(text));
}
function runCheck(policy, args) {
    if (!args.from)
        throw new Error("check requires --from <service|host>");
    if (args.port === undefined)
        throw new Error("check requires --port <n>");
    const targets = [args.to, args.toHost || undefined, args.toIp, args.toDns].filter((t) => t !== undefined);
    if (targets.length !== 1) {
        throw new Error("check requires exactly one of --to, --to-host, --to-ip, --to-dns");
    }
    if (args.from === "host") {
        if (!args.to)
            throw new Error("--from host requires --to <service>");
        policy.service(args.to);
        return policy.decidePublication(args.to, args.port);
    }
    policy.service(args.from);
    if (args.to) {
        policy.service(args.to);
        return policy.decide(args.from, { kind: "peer", service: args.to }, args.port);
    }
    if (args.toHost)
        return policy.decide(args.from, { kind: "host" }, args.port);
    if (args.toIp) {
        const dest = policy.classify(args.toIp);
        if (dest.kind === "invalid")
            throw new Error(dest.detail);
        return policy.decide(args.from, dest, args.port);
    }
    return policy.decideDnsEndpoint(args.from, args.toDns, args.port);
}
/** Entry point for `sshell network ...`; returns a process exit code. */
export async function runNetworkCli(argv) {
    let args;
    try {
        args = parseNetworkArgs(argv);
    }
    catch (err) {
        process.stderr.write(`sshell network: ${err.message}\n${NETWORK_HELP_TEXT}`);
        return 2;
    }
    if (args.action === "help") {
        process.stdout.write(NETWORK_HELP_TEXT);
        return 0;
    }
    const file = path.resolve(args.file);
    let policy;
    try {
        policy = await loadPolicy(file);
    }
    catch (err) {
        const prefix = err instanceof NetworkConfigError ? `${file}: ` : "";
        process.stderr.write(`sshell network: ${prefix}${err.message}\n`);
        return 2;
    }
    if (args.action === "validate") {
        process.stdout.write(`${file} is valid.\n\n${policy.describe()}`);
        return 0;
    }
    if (args.action === "check") {
        try {
            const decision = runCheck(policy, args);
            process.stdout.write(`${decision.allowed ? "ALLOW" : "DENY"}: ${decision.reason}\n`);
            return decision.allowed ? 0 : 1;
        }
        catch (err) {
            process.stderr.write(`sshell network: ${err.message}\n`);
            return 2;
        }
    }
    if (args.shell !== undefined) {
        try {
            policy.service(args.shell);
        }
        catch (err) {
            process.stderr.write(`sshell network: ${err.message}\n`);
            return 2;
        }
    }
    const log = (line) => {
        process.stderr.write(`${line}\n`);
    };
    let group;
    try {
        group = await NetworkGroup.start(policy.config, {
            baseDir: path.dirname(file),
            log,
            onFlow: (f) => {
                if (!f.allowed || args.verbose) {
                    log(`[net] ${f.allowed ? "allow" : "DENY"} ${f.kind} ${f.source} -> ${f.target}: ${f.reason}`);
                }
            },
        });
    }
    catch (err) {
        process.stderr.write(`sshell network: failed to start: ${err.message}\n`);
        return 1;
    }
    const stop = async () => {
        await group.stop();
    };
    if (args.shell !== undefined) {
        log(`opening shell in ${args.shell} (exit to stop the group)`);
        try {
            const { cols, rows } = getTerminalSize();
            const pty = await group.get(args.shell).session.spawnPty("/bin/sh", [], {
                cols,
                rows,
                term: process.env.TERM || "xterm-256color",
                env: policy.service(args.shell).env,
            });
            return await wirePtyToHost(pty);
        }
        finally {
            await stop();
        }
    }
    log(`network up: ${policy.serviceNames.length} service(s). Press Ctrl+C to stop.`);
    await new Promise((resolve) => {
        const onSignal = () => {
            process.off("SIGINT", onSignal);
            process.off("SIGTERM", onSignal);
            resolve();
        };
        process.on("SIGINT", onSignal);
        process.on("SIGTERM", onSignal);
    });
    log("stopping...");
    await stop();
    return 0;
}
//# sourceMappingURL=cli.js.map