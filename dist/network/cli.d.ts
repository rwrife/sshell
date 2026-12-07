export declare const DEFAULT_NETWORK_FILE = "sshell.network.json";
export declare const NETWORK_HELP_TEXT = "Usage:\n  sshell network validate [file]           Validate a manifest and print the compiled topology\n  sshell network check [file] --from <svc|host> <target> --port <n>\n                                           Explain whether a connection would be allowed\n  sshell network up [file] [--shell <svc>] [--verbose]\n                                           Boot every service and enforce the manifest\n\n[file] defaults to ./sshell.network.json\n\ncheck targets (exactly one):\n  --to <svc>       Another service (or, with --from host, a published service)\n  --to-host        The host's loopback (host.sshell.internal / 10.0.2.2)\n  --to-ip <ipv4>   An external address\n  --to-dns <name>  An external DNS name (as matched by \"dns\" endpoint rules)\n\nup options:\n  --shell <svc>    Open an interactive shell in <svc>; the group stops when it exits\n  --verbose        Log every allowed connection/lookup (denials are always logged)\n\nSee docs/networking-guide.md for manifest examples.\n";
interface NetworkArgs {
    action: "validate" | "check" | "up" | "help";
    file: string;
    from?: string;
    to?: string;
    toHost: boolean;
    toIp?: string;
    toDns?: string;
    port?: number;
    shell?: string;
    verbose: boolean;
}
export declare function parseNetworkArgs(argv: string[]): NetworkArgs;
/** Entry point for `sshell network ...`; returns a process exit code. */
export declare function runNetworkCli(argv: string[]): Promise<number>;
export {};
