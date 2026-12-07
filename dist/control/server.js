import crypto from "node:crypto";
import http from "node:http";
import { commitOverlay, ConflictError, SecurityError } from "../fs/commit.js";
import { formatChangesDiff, formatSummary, isBinaryBuffer } from "../fs/diff.js";
import { pickHostFolder } from "../utils/dialog.js";
import { handleMcpMessage } from "./mcp.js";
import { clearActiveSession, writeActiveSession } from "./session-file.js";
const MAX_BODY_BYTES = 16 * 1024 * 1024;
async function readRequestBody(req) {
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
        const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
        total += buf.byteLength;
        if (total > MAX_BODY_BYTES) {
            throw new Error("Request body too large");
        }
        chunks.push(buf);
    }
    return Buffer.concat(chunks);
}
function parseCookies(cookieHeader) {
    const out = {};
    if (!cookieHeader)
        return out;
    for (const part of cookieHeader.split(";")) {
        const idx = part.indexOf("=");
        if (idx <= 0)
            continue;
        const key = part.slice(0, idx).trim();
        const val = part.slice(idx + 1).trim();
        out[key] = decodeURIComponent(val);
    }
    return out;
}
function timingSafeEqualStr(a, b) {
    const ba = Buffer.from(a, "utf8");
    const bb = Buffer.from(b, "utf8");
    if (ba.byteLength !== bb.byteLength)
        return false;
    return crypto.timingSafeEqual(ba, bb);
}
function sendJson(res, status, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Length": Buffer.byteLength(body),
    });
    res.end(body);
}
/**
 * Start a localhost-only Host Control & App Proxy server.
 *
 * - Control endpoints under `/__sshell/*` require the per-session secret token
 *   (via Bearer header, `X-SShell-Token`, query `?token=`, or SameSite=Strict cookie).
 * - When `guestPort` is set, all other routes are proxied straight into the
 *   isolated Linux guest over `vsock` (`vm.fetch`) with zero host network required.
 */
export async function startControlServer(options) {
    const { session, guestPort, onShutdownRequested } = options;
    const token = crypto.randomBytes(24).toString("hex");
    const sseClients = new Set();
    const broadcastEvent = (eventName, data) => {
        const frame = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
        for (const client of sseClients) {
            if (!client.writableEnded) {
                client.write(frame);
            }
        }
    };
    const unsubscribeFs = session.fs
        ? session.fs.onChange((event) => {
            broadcastEvent("fs-change", event);
        })
        : () => { };
    const heartbeat = setInterval(() => {
        for (const client of sseClients) {
            if (!client.writableEnded) {
                client.write(": ping\n\n");
            }
        }
    }, 20_000);
    heartbeat.unref();
    const isAuthorized = (req, urlObj) => {
        const authHeader = req.headers.authorization;
        if (authHeader?.startsWith("Bearer ")) {
            if (timingSafeEqualStr(authHeader.slice(7).trim(), token))
                return true;
        }
        const tokenHeader = req.headers["x-sshell-token"];
        if (typeof tokenHeader === "string" &&
            timingSafeEqualStr(tokenHeader.trim(), token)) {
            return true;
        }
        const queryToken = urlObj.searchParams.get("token");
        if (queryToken && timingSafeEqualStr(queryToken, token)) {
            return true;
        }
        const cookies = parseCookies(req.headers.cookie);
        if (cookies.sshell_token && timingSafeEqualStr(cookies.sshell_token, token)) {
            return true;
        }
        return false;
    };
    const server = http.createServer(async (req, res) => {
        const method = (req.method ?? "GET").toUpperCase();
        const rawUrl = req.url ?? "/";
        const urlObj = new URL(rawUrl, "http://127.0.0.1");
        // Exchange one-time ?token= launch URL for an HttpOnly SameSite=Strict cookie
        // and redirect to the clean URL so the browser address bar stays tidy.
        if (method === "GET" &&
            !urlObj.pathname.startsWith("/__sshell/") &&
            urlObj.searchParams.has("token")) {
            const provided = urlObj.searchParams.get("token") ?? "";
            if (timingSafeEqualStr(provided, token)) {
                urlObj.searchParams.delete("token");
                const cleanLocation = urlObj.pathname + (urlObj.search || "");
                res.writeHead(302, {
                    "Set-Cookie": `sshell_token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict`,
                    Location: cleanLocation || "/",
                    "Cache-Control": "no-store",
                });
                res.end();
                return;
            }
        }
        // ---- Host Control Plane (/ __sshell/*) ----
        if (urlObj.pathname.startsWith("/__sshell/")) {
            if (!isAuthorized(req, urlObj)) {
                sendJson(res, 401, { error: "Unauthorized: valid sshell token required" });
                return;
            }
            try {
                if (method === "GET" && urlObj.pathname === "/__sshell/status") {
                    const changes = session.fs ? await session.fs.collectChanges() : [];
                    sendJson(res, 200, {
                        distro: session.distro,
                        cpus: session.cpus,
                        memoryMiB: session.memoryMiB,
                        workdir: session.fs?.hostDir ?? null,
                        mounted: Boolean(session.fs),
                        netMode: session.netMode,
                        enableNet: session.enableNet,
                        stats: session.fs?.getStats() ?? null,
                        forwards: session.getActiveForwards(),
                        changeCount: changes.length,
                    });
                    return;
                }
                if (method === "GET" && urlObj.pathname === "/__sshell/changes") {
                    if (!session.fs) {
                        sendJson(res, 200, {
                            workdir: null,
                            mounted: false,
                            stats: null,
                            conflicts: [],
                            changes: [],
                        });
                        return;
                    }
                    const changes = await session.fs.collectChanges();
                    const conflicts = await session.fs.detectHostConflicts(changes);
                    sendJson(res, 200, {
                        workdir: session.fs.hostDir,
                        mounted: true,
                        stats: session.fs.getStats(),
                        conflicts,
                        changes: changes.map((c) => ({
                            path: c.path,
                            kind: c.kind,
                            entryKind: c.entryKind,
                            size: c.content?.byteLength ?? 0,
                            originalSize: c.originalContent?.byteLength ?? 0,
                            binary: c.entryKind === "file" &&
                                (c.content
                                    ? isBinaryBuffer(c.content)
                                    : c.originalContent
                                        ? isBinaryBuffer(c.originalContent)
                                        : false),
                        })),
                    });
                    return;
                }
                if (method === "GET" && urlObj.pathname === "/__sshell/diff") {
                    if (!session.fs) {
                        sendJson(res, 200, {
                            summary: "No host directory mounted (--no-mount).",
                            diff: "",
                            count: 0,
                        });
                        return;
                    }
                    const targetPath = urlObj.searchParams.get("path");
                    const allChanges = await session.fs.collectChanges();
                    const filtered = targetPath
                        ? allChanges.filter((c) => c.path === targetPath.replace(/^\/+/, ""))
                        : allChanges;
                    sendJson(res, 200, {
                        summary: formatSummary(filtered, { color: false }),
                        diff: formatChangesDiff(filtered, { color: false }),
                        count: filtered.length,
                    });
                    return;
                }
                if (method === "GET" && urlObj.pathname === "/__sshell/events") {
                    res.writeHead(200, {
                        "Content-Type": "text/event-stream; charset=utf-8",
                        "Cache-Control": "no-cache, no-transform",
                        Connection: "keep-alive",
                    });
                    res.write(`event: ready\ndata: ${JSON.stringify({ workdir: session.fs?.hostDir ?? null })}\n\n`);
                    sseClients.add(res);
                    req.on("close", () => {
                        sseClients.delete(res);
                    });
                    return;
                }
                if (method === "POST" && urlObj.pathname === "/__sshell/commit") {
                    if (!session.fs) {
                        sendJson(res, 400, {
                            error: "No host directory mounted (--no-mount).",
                        });
                        return;
                    }
                    const raw = await readRequestBody(req);
                    const body = raw.byteLength
                        ? JSON.parse(raw.toString("utf8"))
                        : {};
                    try {
                        const result = await commitOverlay(session.fs, {
                            paths: body.paths,
                            force: body.force,
                        });
                        sendJson(res, 200, { ok: true, result });
                    }
                    catch (err) {
                        if (err instanceof ConflictError) {
                            sendJson(res, 409, {
                                error: "conflict",
                                message: err.message,
                                conflicts: err.conflicts,
                            });
                            return;
                        }
                        if (err instanceof SecurityError) {
                            sendJson(res, 403, {
                                error: "security",
                                message: err.message,
                            });
                            return;
                        }
                        throw err;
                    }
                    return;
                }
                if (method === "POST" && urlObj.pathname === "/__sshell/discard") {
                    if (!session.fs) {
                        sendJson(res, 400, {
                            error: "No host directory mounted (--no-mount).",
                        });
                        return;
                    }
                    const raw = await readRequestBody(req);
                    const body = raw.byteLength
                        ? JSON.parse(raw.toString("utf8"))
                        : {};
                    if (body.path) {
                        session.fs.discardPath(body.path);
                    }
                    else {
                        session.fs.reset();
                    }
                    await session.dropGuestFsCache();
                    sendJson(res, 200, { ok: true });
                    return;
                }
                if (method === "POST" && urlObj.pathname === "/__sshell/exec") {
                    const raw = await readRequestBody(req);
                    const body = raw.byteLength
                        ? JSON.parse(raw.toString("utf8"))
                        : {};
                    let result;
                    if (typeof body.shell === "string") {
                        result = await session.exec("/bin/sh", ["-c", body.shell], {
                            cwd: body.cwd,
                            env: options.execEnv,
                        });
                    }
                    else if (typeof body.cmd === "string" && body.cmd.length > 0) {
                        result = await session.exec(body.cmd, body.args ?? [], {
                            cwd: body.cwd,
                            env: options.execEnv,
                        });
                    }
                    else {
                        sendJson(res, 400, {
                            error: 'Provide either "shell" (string) or "cmd" (string)',
                        });
                        return;
                    }
                    sendJson(res, 200, result);
                    return;
                }
                if (method === "POST" && urlObj.pathname === "/__sshell/pick-folder") {
                    if (!session.fs) {
                        sendJson(res, 400, {
                            error: "Cannot switch folder when running in --no-mount mode",
                        });
                        return;
                    }
                    const raw = await readRequestBody(req);
                    const body = raw.byteLength
                        ? JSON.parse(raw.toString("utf8"))
                        : {};
                    if (!body.force) {
                        const pending = await session.fs.collectChanges();
                        if (pending.length > 0) {
                            sendJson(res, 409, {
                                error: "uncommitted",
                                changeCount: pending.length,
                                message: `You have ${pending.length} uncommitted change(s). Commit or discard before switching folders.`,
                            });
                            return;
                        }
                    }
                    const picked = await pickHostFolder("Choose a folder for SShell Notes", session.fs.hostDir);
                    if (!picked) {
                        sendJson(res, 200, { cancelled: true, workdir: session.fs.hostDir });
                        return;
                    }
                    const switched = await session.switchWorkdir(picked);
                    sendJson(res, 200, { ok: true, workdir: switched });
                    return;
                }
                if (method === "POST" && urlObj.pathname === "/__sshell/switch-workdir") {
                    if (!session.fs) {
                        sendJson(res, 400, {
                            error: "Cannot switch workdir when running in --no-mount mode",
                        });
                        return;
                    }
                    const raw = await readRequestBody(req);
                    const body = raw.byteLength
                        ? JSON.parse(raw.toString("utf8"))
                        : {};
                    if (!body.path || typeof body.path !== "string") {
                        sendJson(res, 400, { error: 'Missing required "path" string' });
                        return;
                    }
                    if (!body.force) {
                        const pending = await session.fs.collectChanges();
                        if (pending.length > 0) {
                            sendJson(res, 409, {
                                error: "uncommitted",
                                changeCount: pending.length,
                                message: `You have ${pending.length} uncommitted change(s). Commit or discard before switching folders.`,
                            });
                            return;
                        }
                    }
                    const switched = await session.switchWorkdir(body.path);
                    sendJson(res, 200, { ok: true, workdir: switched });
                    return;
                }
                if (method === "POST" && urlObj.pathname === "/__sshell/mcp") {
                    const raw = await readRequestBody(req);
                    let payload;
                    try {
                        payload = JSON.parse(raw.toString("utf8"));
                    }
                    catch {
                        sendJson(res, 400, {
                            jsonrpc: "2.0",
                            id: null,
                            error: { code: -32700, message: "Parse error" },
                        });
                        return;
                    }
                    if (Array.isArray(payload)) {
                        const responses = [];
                        for (const item of payload) {
                            const r = await handleMcpMessage(session, item);
                            if (r)
                                responses.push(r);
                        }
                        if (responses.length === 0) {
                            res.writeHead(202, { "Cache-Control": "no-store" });
                            res.end();
                            return;
                        }
                        sendJson(res, 200, responses);
                        return;
                    }
                    const response = await handleMcpMessage(session, payload);
                    if (!response) {
                        res.writeHead(202, { "Cache-Control": "no-store" });
                        res.end();
                        return;
                    }
                    sendJson(res, 200, response);
                    return;
                }
                if (method === "GET" && urlObj.pathname === "/__sshell/mcp-config") {
                    const hostOrigin = `http://${req.headers.host || `127.0.0.1:${actualPort}`}`;
                    const liveMcpUrl = `${hostOrigin}/__sshell/mcp`;
                    sendJson(res, 200, {
                        mcpUrl: liveMcpUrl,
                        token,
                        stdioConfig: {
                            mcpServers: {
                                sshell: {
                                    command: "sshell",
                                    args: ["mcp", "--attach"],
                                },
                            },
                        },
                        httpConfig: {
                            mcpServers: {
                                sshell: {
                                    url: liveMcpUrl,
                                    headers: {
                                        Authorization: `Bearer ${token}`,
                                    },
                                },
                            },
                        },
                    });
                    return;
                }
                if (method === "POST" && urlObj.pathname === "/__sshell/shutdown") {
                    const raw = await readRequestBody(req);
                    const body = raw.length ? JSON.parse(raw.toString("utf8")) : {};
                    await options.beforeShutdown?.(body.discard === true);
                    sendJson(res, 200, { ok: true });
                    if (onShutdownRequested) {
                        setTimeout(onShutdownRequested, 50);
                    }
                    return;
                }
                if (method === "GET" && urlObj.pathname === "/__sshell/console-output" && options.console) {
                    sendJson(res, 200, { output: options.console.output() });
                    return;
                }
                sendJson(res, 404, { error: "Unknown control endpoint" });
            }
            catch (err) {
                sendJson(res, 500, {
                    error: err instanceof Error ? err.message : String(err),
                });
            }
            return;
        }
        // ---- Proxy to Guest App over vsock ----
        if (guestPort !== undefined) {
            try {
                const hasBody = method !== "GET" && method !== "HEAD";
                const reqBody = hasBody ? await readRequestBody(req) : undefined;
                const headers = {};
                for (const [k, v] of Object.entries(req.headers)) {
                    if (!v)
                        continue;
                    const lower = k.toLowerCase();
                    if (lower === "host" ||
                        lower === "connection" ||
                        lower === "cookie" ||
                        lower === "authorization" ||
                        lower === "x-sshell-token" ||
                        lower === "content-length" ||
                        lower === "transfer-encoding") {
                        continue;
                    }
                    headers[k] = Array.isArray(v) ? v.join(", ") : v;
                }
                const guestRes = await session.fetchGuest(guestPort, rawUrl, {
                    method,
                    headers,
                    body: reqBody ? new Uint8Array(reqBody) : undefined,
                });
                const resBuf = Buffer.from(await guestRes.arrayBuffer());
                const outHeaders = {};
                guestRes.headers.forEach((value, key) => {
                    const lower = key.toLowerCase();
                    if (lower === "transfer-encoding" || lower === "connection")
                        return;
                    outHeaders[key] = value;
                });
                outHeaders["content-length"] = String(resBuf.byteLength);
                outHeaders["cache-control"] ??= "no-store";
                res.writeHead(guestRes.status, outHeaders);
                res.end(resBuf);
            }
            catch (err) {
                sendJson(res, 502, {
                    error: `Guest app unreachable on port ${guestPort}: ${err instanceof Error ? err.message : String(err)}`,
                });
            }
            return;
        }
        sendJson(res, 200, {
            name: "sshell",
            status: "running",
            workdir: session.fs?.hostDir ?? null,
            mounted: Boolean(session.fs),
            netMode: session.netMode,
            endpoints: [
                "GET /__sshell/status",
                "GET /__sshell/changes",
                "GET /__sshell/diff",
                "GET /__sshell/events",
                "POST /__sshell/commit",
                "POST /__sshell/discard",
                "POST /__sshell/exec",
            ],
        });
    });
    server.on("upgrade", (req, socket, head) => {
        socket.on("error", () => { });
        try {
            const urlObj = new URL(req.url ?? "/", "http://127.0.0.1");
            if (!isAuthorized(req, urlObj)) {
                socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
            }
            else if (urlObj.pathname === "/__sshell/console" && options.console &&
                req.headers.upgrade === "sshell-console") {
                options.console.connect(socket, head);
            }
            else {
                socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
            }
        }
        catch {
            socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
        }
    });
    await new Promise((resolve, reject) => {
        const onError = (err) => {
            server.off("listening", onListening);
            reject(err);
        };
        const onListening = () => {
            server.off("error", onError);
            resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(options.port ?? 0, "127.0.0.1");
    });
    const addr = server.address();
    const actualPort = addr && typeof addr === "object" ? addr.port : 0;
    const url = `http://127.0.0.1:${actualPort}`;
    const mcpUrl = `${url}/__sshell/mcp`;
    const launchUrl = `${url}/?token=${token}`;
    if (options.registerSession) {
        await writeActiveSession({
            pid: process.pid,
            app: options.appName ?? "sshell",
            url,
            mcpUrl,
            token,
            workdir: session.fs?.hostDir ?? "(none)",
            distro: session.distro,
            startedAt: new Date().toISOString(),
        }, options.sessionDir).catch(() => { });
    }
    let closed = false;
    return {
        port: actualPort,
        token,
        url,
        mcpUrl,
        launchUrl,
        async close() {
            if (closed)
                return;
            closed = true;
            clearInterval(heartbeat);
            unsubscribeFs();
            if (options.registerSession) {
                await clearActiveSession(process.pid, options.sessionDir).catch(() => { });
            }
            for (const client of sseClients) {
                client.end();
            }
            sseClients.clear();
            await new Promise((resolve) => {
                server.close(() => resolve());
            });
        },
    };
}
//# sourceMappingURL=server.js.map