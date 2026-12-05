import readline from "node:readline";
import pkg from "../../package.json" with { type: "json" };
import type { SandboxSession } from "../backend/session.js";
import { commitOverlay, ConflictError, SecurityError } from "../fs/commit.js";
import { formatChangesDiff, formatSummary } from "../fs/diff.js";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const MCP_TOOLS = [
  {
    name: "sandbox_exec",
    description:
      "Execute a shell command inside the isolated Linux VM mounted at /work (Copy-on-Write; host disk is untouched until committed).",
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
    name: "sandbox_read_file",
    description:
      "Read a UTF-8 file from the sandboxed Copy-on-Write /work filesystem.",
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
    name: "sandbox_changes",
    description:
      "List all uncommitted additions, modifications, deletions, and external host conflicts in the ephemeral CoW filesystem.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "sandbox_diff",
    description:
      "Return unified text diffs for all uncommitted changes or a single file.",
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
    description:
      "Atomically commit all or selected sandbox changes to the real host directory after security and conflict checks.",
    inputSchema: {
      type: "object",
      properties: {
        paths: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional subset of relative paths to commit (commits all if omitted)",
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
    description:
      "Discard uncommitted changes in memory (either a single path or the entire session) without rebooting the VM.",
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

export async function handleMcpMessage(
  session: SandboxSession,
  req: JsonRpcRequest,
): Promise<JsonRpcResponse | null> {
  // JSON-RPC notifications have no id and require no response
  if (req.id === undefined) {
    return null;
  }

  const ok = (result: unknown): JsonRpcResponse => ({
    jsonrpc: "2.0",
    id: req.id ?? null,
    result,
  });

  const fail = (code: number, message: string): JsonRpcResponse => ({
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
        const params = (req.params ?? {}) as {
          name?: string;
          arguments?: Record<string, unknown>;
        };
        const name = params.name ?? "";
        const args = params.arguments ?? {};

        if (name === "sandbox_exec") {
          const command = String(args.command ?? "");
          if (!command) {
            return ok({
              isError: true,
              content: [{ type: "text", text: "Missing required argument: command" }],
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
                text: JSON.stringify(
                  {
                    exitCode: res.exitCode,
                    stdout: res.stdout,
                    stderr: res.stderr,
                  },
                  null,
                  2,
                ),
              },
            ],
          });
        }

        if (name === "sandbox_read_file") {
          const p = String(args.path ?? "");
          const text = await session.fs.readText(p);
          return ok({ content: [{ type: "text", text }] });
        }

        if (name === "sandbox_changes") {
          const changes = await session.fs.collectChanges();
          const conflicts = await session.fs.detectHostConflicts(changes);
          return ok({
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    workdir: session.fs.hostDir,
                    summary: formatSummary(changes, { color: false }),
                    changes: changes.map((c) => ({
                      path: c.path,
                      kind: c.kind,
                      entryKind: c.entryKind,
                    })),
                    conflicts,
                  },
                  null,
                  2,
                ),
              },
            ],
          });
        }

        if (name === "sandbox_diff") {
          const targetPath =
            typeof args.path === "string" ? args.path.replace(/^\/+/, "") : undefined;
          const allChanges = await session.fs.collectChanges();
          const filtered = targetPath
            ? allChanges.filter((c) => c.path === targetPath)
            : allChanges;
          const diff =
            formatChangesDiff(filtered, { color: false }) || "No changes.";
          return ok({ content: [{ type: "text", text: diff }] });
        }

        if (name === "sandbox_commit") {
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
          } catch (err) {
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
          if (typeof args.path === "string" && args.path.length > 0) {
            session.fs.discardPath(args.path);
            await session.dropGuestFsCache();
            return ok({
              content: [{ type: "text", text: `Discarded changes for ${args.path}.` }],
            });
          }
          session.fs.reset();
          await session.dropGuestFsCache();
          return ok({
            content: [{ type: "text", text: "Discarded all uncommitted changes." }],
          });
        }

        return fail(-32602, `Unknown tool: ${name}`);
      }

      default:
        return fail(-32601, `Method not found: ${req.method}`);
    }
  } catch (err) {
    return fail(-32603, err instanceof Error ? err.message : String(err));
  }
}

/**
 * Run a zero-dependency MCP (Model Context Protocol) JSON-RPC 2.0 server over
 * stdio backed by a live SandboxSession.
 */
export async function runMcpServer(session: SandboxSession): Promise<void> {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  try {
    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed: JsonRpcRequest;
      try {
        parsed = JSON.parse(trimmed) as JsonRpcRequest;
      } catch {
        const errRes: JsonRpcResponse = {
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
  } finally {
    rl.close();
  }
}
