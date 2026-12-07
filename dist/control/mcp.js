import readline from "node:readline";
import pkg from "../../package.json" with { type: "json" };
import { commitOverlay, ConflictError, SecurityError } from "../fs/commit.js";
import { formatChangesDiff, formatSummary } from "../fs/diff.js";
import { getAncestors, normalizeGuestPath } from "../utils/paths.js";
import { readActiveSession } from "./session-file.js";
export const MCP_TOOLS = [
    {
        name: "sandbox_exec",
        description: "Execute a shell command inside the isolated Linux VM mounted at /work (Copy-on-Write; host disk is untouched until committed).",
        inputSchema: {
            type: "object",
            properties: {
                command: {
                    type: "string",
                    description: "Shell command to execute via /bin/sh -c inside /work",
                },
                cwd: {
                    type: "string",
                    description: "Working directory inside the guest (defaults to /work)",
                },
            },
            required: ["command"],
        },
    },
    {
        name: "sandbox_list_files",
        description: "List entries in a directory inside the sandboxed Copy-on-Write /work filesystem.",
        inputSchema: {
            type: "object",
            properties: {
                path: {
                    type: "string",
                    description: "Directory path relative to /work (defaults to '/')",
                },
            },
        },
    },
    {
        name: "sandbox_read_file",
        description: "Read a UTF-8 file from the sandboxed Copy-on-Write /work filesystem.",
        inputSchema: {
            type: "object",
            properties: {
                path: {
                    type: "string",
                    description: "Path relative to /work (e.g. 'notes/todo.md')",
                },
            },
            required: ["path"],
        },
    },
    {
        name: "sandbox_write_file",
        description: "Create or overwrite a UTF-8 file in the sandboxed Copy-on-Write /work filesystem (creates parent directories automatically; host disk stays untouched until committed).",
        inputSchema: {
            type: "object",
            properties: {
                path: {
                    type: "string",
                    description: "Path relative to /work (e.g. 'meeting-notes.md')",
                },
                content: {
                    type: "string",
                    description: "UTF-8 text content to write",
                },
            },
            required: ["path", "content"],
        },
    },
    {
        name: "sandbox_status",
        description: "Return the live sandbox VM status, mounted host workdir, network mode, and Copy-on-Write memory stats.",
        inputSchema: {
            type: "object",
            properties: {},
        },
    },
    {
        name: "sandbox_changes",
        description: "List all uncommitted additions, modifications, deletions, and external host conflicts in the ephemeral CoW filesystem.",
        inputSchema: {
            type: "object",
            properties: {},
        },
    },
    {
        name: "sandbox_diff",
        description: "Return unified text diffs for all uncommitted changes or a single file.",
        inputSchema: {
            type: "object",
            properties: {
                path: {
                    type: "string",
                    description: "Optional relative file path to diff",
                },
            },
        },
    },
    {
        name: "sandbox_commit",
        description: "Atomically commit all or selected sandbox changes to the real host directory after security and conflict checks.",
        inputSchema: {
            type: "object",
            properties: {
                paths: {
                    type: "array",
                    items: { type: "string" },
                    description: "Optional subset of relative paths to commit (commits all if omitted)",
                },
                force: {
                    type: "boolean",
                    description: "Overwrite even if external host modifications were detected",
                },
            },
        },
    },
    {
        name: "sandbox_reset",
        description: "Discard uncommitted changes in memory (either a single path or the entire session) without rebooting the VM.",
        inputSchema: {
            type: "object",
            properties: {
                path: {
                    type: "string",
                    description: "Optional single relative path to discard (resets all if omitted)",
                },
            },
        },
    },
];
async function writeFileToOverlay(overlay, rawPath, content) {
    const norm = normalizeGuestPath(rawPath);
    if (norm === "/") {
        throw new Error("Cannot write file at root '/'");
    }
    for (const anc of getAncestors(norm)) {
        try {
            await overlay.getattr(anc);
        }
        catch {
            await overlay.mkdir(anc, 0o755);
        }
    }
    const bytes = new TextEncoder().encode(content);
    let fh;
    try {
        fh = await overlay.open(norm, {
            read: false,
            write: true,
            truncate: true,
            append: false,
        });
    }
    catch {
        fh = await overlay.create(norm, 0o644);
    }
    try {
        if (bytes.byteLength > 0) {
            await fh.write(0, bytes);
        }
    }
    finally {
        await fh.close?.();
    }
    return bytes.byteLength;
}
export async function handleMcpMessage(session, req) {
    // JSON-RPC notifications have no id and require no response
    if (req.id === undefined) {
        return null;
    }
    const ok = (result) => ({
        jsonrpc: "2.0",
        id: req.id ?? null,
        result,
    });
    const fail = (code, message) => ({
        jsonrpc: "2.0",
        id: req.id ?? null,
        error: { code, message },
    });
    try {
        switch (req.method) {
            case "initialize":
                return ok({
                    protocolVersion: "2024-11-05",
                    capabilities: { tools: {} },
                    serverInfo: { name: "sshell", version: pkg.version },
                });
            case "ping":
                return ok({});
            case "tools/list":
                return ok({ tools: MCP_TOOLS });
            case "tools/call": {
                const params = (req.params ?? {});
                const name = params.name ?? "";
                const args = params.arguments ?? {};
                if (name === "sandbox_exec") {
                    const command = String(args.command ?? "");
                    if (!command) {
                        return ok({
                            isError: true,
                            content: [
                                { type: "text", text: "Missing required argument: command" },
                            ],
                        });
                    }
                    const res = await session.exec("/bin/sh", ["-c", command], {
                        cwd: typeof args.cwd === "string" ? args.cwd : undefined,
                    });
                    return ok({
                        isError: (res.exitCode ?? 1) !== 0,
                        content: [
                            {
                                type: "text",
                                text: JSON.stringify({
                                    exitCode: res.exitCode,
                                    stdout: res.stdout,
                                    stderr: res.stderr,
                                }, null, 2),
                            },
                        ],
                    });
                }
                if (name === "sandbox_list_files") {
                    if (!session.fs) {
                        return ok({
                            isError: true,
                            content: [
                                { type: "text", text: "No host directory mounted (--no-mount)." },
                            ],
                        });
                    }
                    const dir = typeof args.path === "string" && args.path.length > 0
                        ? args.path
                        : "/";
                    const entries = await session.fs.readdir(dir);
                    return ok({
                        content: [
                            {
                                type: "text",
                                text: JSON.stringify({ path: dir, entries }, null, 2),
                            },
                        ],
                    });
                }
                if (name === "sandbox_read_file") {
                    if (!session.fs) {
                        return ok({
                            isError: true,
                            content: [
                                { type: "text", text: "No host directory mounted (--no-mount)." },
                            ],
                        });
                    }
                    const p = String(args.path ?? "");
                    const text = await session.fs.readText(p);
                    return ok({ content: [{ type: "text", text }] });
                }
                if (name === "sandbox_write_file") {
                    if (!session.fs) {
                        return ok({
                            isError: true,
                            content: [
                                { type: "text", text: "No host directory mounted (--no-mount)." },
                            ],
                        });
                    }
                    const p = String(args.path ?? "");
                    const content = String(args.content ?? "");
                    if (!p) {
                        return ok({
                            isError: true,
                            content: [
                                { type: "text", text: "Missing required argument: path" },
                            ],
                        });
                    }
                    const bytes = await writeFileToOverlay(session.fs, p, content);
                    await session.dropGuestFsCache();
                    return ok({
                        content: [
                            {
                                type: "text",
                                text: JSON.stringify({
                                    ok: true,
                                    path: p.replace(/^\/+/, ""),
                                    bytes,
                                    note: "Written to ephemeral VM memory (host disk untouched until committed).",
                                }, null, 2),
                            },
                        ],
                    });
                }
                if (name === "sandbox_status") {
                    const changes = session.fs ? await session.fs.collectChanges() : [];
                    return ok({
                        content: [
                            {
                                type: "text",
                                text: JSON.stringify({
                                    distro: session.distro,
                                    cpus: session.cpus,
                                    memoryMiB: session.memoryMiB,
                                    workdir: session.fs?.hostDir ?? null,
                                    mounted: Boolean(session.fs),
                                    netMode: session.netMode,
                                    enableNet: session.enableNet,
                                    changeCount: changes.length,
                                    stats: session.fs?.getStats() ?? null,
                                    forwards: session.getActiveForwards(),
                                }, null, 2),
                            },
                        ],
                    });
                }
                if (name === "sandbox_changes") {
                    if (!session.fs) {
                        return ok({
                            content: [
                                {
                                    type: "text",
                                    text: JSON.stringify({
                                        workdir: null,
                                        mounted: false,
                                        summary: "No host directory mounted (--no-mount).",
                                        changes: [],
                                        conflicts: [],
                                    }, null, 2),
                                },
                            ],
                        });
                    }
                    const changes = await session.fs.collectChanges();
                    const conflicts = await session.fs.detectHostConflicts(changes);
                    return ok({
                        content: [
                            {
                                type: "text",
                                text: JSON.stringify({
                                    workdir: session.fs.hostDir,
                                    summary: formatSummary(changes, { color: false }),
                                    changes: changes.map((c) => ({
                                        path: c.path,
                                        kind: c.kind,
                                        entryKind: c.entryKind,
                                    })),
                                    conflicts,
                                }, null, 2),
                            },
                        ],
                    });
                }
                if (name === "sandbox_diff") {
                    if (!session.fs) {
                        return ok({
                            content: [
                                { type: "text", text: "No host directory mounted (--no-mount)." },
                            ],
                        });
                    }
                    const targetPath = typeof args.path === "string"
                        ? args.path.replace(/^\/+/, "")
                        : undefined;
                    const allChanges = await session.fs.collectChanges();
                    const filtered = targetPath
                        ? allChanges.filter((c) => c.path === targetPath)
                        : allChanges;
                    const diff = formatChangesDiff(filtered, { color: false }) || "No changes.";
                    return ok({ content: [{ type: "text", text: diff }] });
                }
                if (name === "sandbox_commit") {
                    if (!session.fs) {
                        return ok({
                            isError: true,
                            content: [
                                { type: "text", text: "No host directory mounted (--no-mount)." },
                            ],
                        });
                    }
                    const paths = Array.isArray(args.paths)
                        ? args.paths.map(String)
                        : undefined;
                    const force = Boolean(args.force);
                    try {
                        const result = await commitOverlay(session.fs, { paths, force });
                        return ok({
                            content: [
                                {
                                    type: "text",
                                    text: JSON.stringify({ ok: true, result }, null, 2),
                                },
                            ],
                        });
                    }
                    catch (err) {
                        if (err instanceof ConflictError || err instanceof SecurityError) {
                            return ok({
                                isError: true,
                                content: [{ type: "text", text: err.message }],
                            });
                        }
                        throw err;
                    }
                }
                if (name === "sandbox_reset") {
                    if (!session.fs) {
                        return ok({
                            isError: true,
                            content: [
                                { type: "text", text: "No host directory mounted (--no-mount)." },
                            ],
                        });
                    }
                    if (typeof args.path === "string" && args.path.length > 0) {
                        session.fs.discardPath(args.path);
                        await session.dropGuestFsCache();
                        return ok({
                            content: [
                                { type: "text", text: `Discarded changes for ${args.path}.` },
                            ],
                        });
                    }
                    session.fs.reset();
                    await session.dropGuestFsCache();
                    return ok({
                        content: [
                            { type: "text", text: "Discarded all uncommitted changes." },
                        ],
                    });
                }
                return fail(-32602, `Unknown tool: ${name}`);
            }
            default:
                return fail(-32601, `Method not found: ${req.method}`);
        }
    }
    catch (err) {
        return fail(-32603, err instanceof Error ? err.message : String(err));
    }
}
/**
 * Run a zero-dependency MCP (Model Context Protocol) JSON-RPC 2.0 server over
 * stdio backed directly by a local SandboxSession.
 */
export async function runMcpServer(session) {
    const rl = readline.createInterface({
        input: process.stdin,
        crlfDelay: Infinity,
    });
    try {
        for await (const line of rl) {
            const trimmed = line.trim();
            if (!trimmed)
                continue;
            let parsed;
            try {
                parsed = JSON.parse(trimmed);
            }
            catch {
                const errRes = {
                    jsonrpc: "2.0",
                    id: null,
                    error: { code: -32700, message: "Parse error" },
                };
                process.stdout.write(`${JSON.stringify(errRes)}\n`);
                continue;
            }
            const response = await handleMcpMessage(session, parsed);
            if (response) {
                process.stdout.write(`${JSON.stringify(response)}\n`);
            }
        }
    }
    finally {
        rl.close();
    }
}
/**
 * Forward a single JSON-RPC request to a live running sshell Control Server's
 * Streamable HTTP `/__sshell/mcp` endpoint (auto-discovering `~/.sshell/session.json`
 * when no explicit URL/token is provided).
 */
export async function forwardMcpToLiveSession(req, options = {}) {
    let mcpUrl = options.mcpUrl;
    let token = options.token;
    if (!mcpUrl || !token) {
        const active = await readActiveSession(options.sessionDir);
        if (!active) {
            if (req.id === undefined)
                return null;
            return {
                jsonrpc: "2.0",
                id: req.id ?? null,
                error: {
                    code: -32000,
                    message: "No running sshell session found. Launch SShell Notes or `sshell serve` first, or run `sshell mcp --standalone`.",
                },
            };
        }
        mcpUrl = active.mcpUrl;
        token = active.token;
    }
    const res = await fetch(mcpUrl, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(req),
    });
    if (res.status === 202 || res.status === 204) {
        return null;
    }
    if (!res.ok) {
        const text = await res.text().catch(() => res.statusText);
        if (req.id === undefined)
            return null;
        return {
            jsonrpc: "2.0",
            id: req.id ?? null,
            error: {
                code: -32001,
                message: `Live sshell MCP endpoint returned HTTP ${res.status}: ${text}`,
            },
        };
    }
    return (await res.json());
}
/**
 * Stdio-to-HTTP MCP bridge: allows any stdio MCP client (Claude Desktop,
 * Cursor, Antigravity, Codex) to talk directly to a live running SShell Notes
 * or `sshell serve` VM, dynamically following `~/.sshell/session.json`.
 */
export async function runMcpBridge(options = {}) {
    const rl = readline.createInterface({
        input: process.stdin,
        crlfDelay: Infinity,
    });
    try {
        for await (const line of rl) {
            const trimmed = line.trim();
            if (!trimmed)
                continue;
            let parsed;
            try {
                parsed = JSON.parse(trimmed);
            }
            catch {
                const errRes = {
                    jsonrpc: "2.0",
                    id: null,
                    error: { code: -32700, message: "Parse error" },
                };
                process.stdout.write(`${JSON.stringify(errRes)}\n`);
                continue;
            }
            try {
                const response = await forwardMcpToLiveSession(parsed, options);
                if (response) {
                    process.stdout.write(`${JSON.stringify(response)}\n`);
                }
            }
            catch (err) {
                if (parsed.id !== undefined) {
                    const errRes = {
                        jsonrpc: "2.0",
                        id: parsed.id ?? null,
                        error: {
                            code: -32002,
                            message: `Failed to reach live sshell session: ${err instanceof Error ? err.message : String(err)}`,
                        },
                    };
                    process.stdout.write(`${JSON.stringify(errRes)}\n`);
                }
            }
        }
    }
    finally {
        rl.close();
    }
}
//# sourceMappingURL=mcp.js.map