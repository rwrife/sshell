import { spawn } from "node:child_process";
import fsp from "node:fs/promises";
import path from "node:path";
import { startSessionWithPresets } from "../backend/unkernel.js";
import { startControlServer } from "../control/server.js";
import { OverlayFs } from "../fs/overlay-fs.js";
import { mergePresetConfigs, resolvePresets } from "../presets/index.js";
import { resolveSshellLauncherCommand } from "../setup/install.js";
import { attachConsole, InstanceConsole } from "./console.js";
import { instanceDir, listInstances, pidAlive, publicInstance, readInstance, reserveInstance, writeInstance, } from "./registry.js";
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export async function instanceRequest(record, endpoint, body, timeout = 5000) {
    if (record.state !== "running" || !record.url || !record.token) {
        throw new Error(`Instance "${record.name}" is ${record.state}. ${record.error ?? ""}`.trim());
    }
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(record.url))
        throw new Error("Invalid instance endpoint.");
    const res = await fetch(`${record.url}/__sshell/${endpoint}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { Authorization: `Bearer ${record.token}`, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
        redirect: "error",
    });
    const result = await res.json();
    if (!res.ok)
        throw new Error(`Instance request failed (${res.status}): ${JSON.stringify(result)}`);
    return result;
}
export async function startInstance(opts) {
    const record = await reserveInstance({
        name: opts.instanceName, distro: opts.distro,
        workdir: opts.mount ? opts.workdir : undefined,
    });
    const log = await fsp.open(path.join(instanceDir(record.name), "supervisor.log"), "a", 0o600);
    const launcher = resolveSshellLauncherCommand(["--instance-worker", record.name]);
    const child = spawn(launcher.executable, launcher.args, {
        detached: true,
        windowsHide: true,
        stdio: ["pipe", log.fd, log.fd],
        cwd: opts.workdir,
    });
    await log.close();
    let launchError;
    let exited = false;
    child.once("error", (err) => { launchError = err; });
    child.once("exit", () => { exited = true; });
    child.stdin.on("error", (err) => { launchError = err; });
    // Runtime env values travel over a private pipe, never command-line args or disk.
    child.stdin.end(JSON.stringify(opts));
    try {
        const deadline = Date.now() + 300_000;
        while (Date.now() < deadline) {
            if (launchError)
                throw launchError;
            const current = await readInstance(record.name);
            if (current.state === "running") {
                await instanceRequest(current, "status");
                child.unref();
                return current;
            }
            if (current.state === "failed" || exited) {
                throw new Error(current.error ?? `Supervisor exited before readiness. See ${instanceDir(record.name)}/supervisor.log`);
            }
            await delay(100);
        }
        throw new Error("VM startup timed out after 5 minutes.");
    }
    catch (err) {
        // This is the child we just spawned, never an arbitrary PID from a stale record.
        if (!exited && child.pid) {
            child.kill("SIGKILL");
            await new Promise((resolve) => {
                if (exited)
                    resolve();
                else
                    child.once("exit", () => resolve());
            });
        }
        const error = err instanceof Error ? err.message : String(err);
        await writeInstance({ ...record, pid: child.pid ?? 0, state: "failed", error, stoppedAt: new Date().toISOString() });
        throw err;
    }
}
export async function runInstanceWorker(name) {
    let record = await readInstance(name);
    if (record.state !== "starting")
        throw new Error("Instance is not awaiting startup.");
    const lease = await fsp.open(path.join(instanceDir(name), "worker.lock"), "wx", 0o600);
    await lease.close();
    record = { ...record, pid: process.pid };
    await writeInstance(record);
    let recordWrites = Promise.resolve();
    const save = (patch) => {
        record = { ...record, ...patch };
        const snapshot = record;
        recordWrites = recordWrites.then(() => writeInstance(snapshot));
        return recordWrites;
    };
    let session;
    let server;
    let console;
    let finish;
    const done = new Promise((resolve) => { finish = resolve; });
    const signal = () => {
        process.stderr.write("Supervisor received termination signal; volatile VM state will be discarded.\n");
        finish();
    };
    process.on("SIGTERM", signal);
    process.on("SIGINT", signal);
    let code = 0;
    try {
        let raw = "";
        for await (const chunk of process.stdin) {
            raw += String(chunk);
            if (Buffer.byteLength(raw) > 1024 * 1024)
                throw new Error("Instance configuration too large.");
        }
        const opts = JSON.parse(raw);
        const presets = resolvePresets(opts.presets);
        session = await startSessionWithPresets({
            distro: opts.distro, netMode: opts.netMode, cpus: opts.cpus, memoryMiB: opts.memoryMiB,
            fs: opts.mount ? new OverlayFs(opts.workdir) : undefined,
            presets, env: opts.env, useCache: opts.useCache, rebuildCache: opts.rebuildCache,
        });
        for (const spec of opts.forwards)
            await session.forward(spec.hostPort, spec.guestPort);
        const command = opts.command ?? mergePresetConfigs(presets).defaultCommand ?? ["/bin/sh"];
        const [file, ...args] = command;
        const pty = await session.spawnPty(file, args, {
            cols: 80, rows: 24, term: process.env.TERM || "xterm-256color", env: opts.env,
        });
        console = new InstanceConsole(pty);
        // Exiting the console leaves the VM warm for vm exec, diff and commit.
        const consoleDone = console.ended.then(async (consoleExitCode) => {
            await save({ consoleExitCode });
        });
        void consoleDone.catch((err) => {
            record = { ...record, state: "failed", error: `Console failed: ${err.message}` };
            finish();
        });
        server = await startControlServer({
            session, appName: `vm:${name}`, registerSession: false, console, execEnv: opts.env,
            beforeShutdown: async (discard) => {
                const changes = session.fs ? await session.fs.collectChanges() : [];
                if (changes.length && !discard) {
                    throw new Error(`${changes.length} uncommitted change(s). Run vm diff/commit, or vm stop ${name} --discard.`);
                }
            },
            onShutdownRequested: finish,
        });
        await save({ state: "running", url: server.url, token: server.token });
        await done;
        if (record.state === "failed")
            throw new Error(record.error);
    }
    catch (err) {
        code = 1;
        const error = err instanceof Error ? err.message : String(err);
        process.stderr.write(`Instance failed: ${error}\n`);
        record = { ...record, state: "failed", error };
    }
    finally {
        console?.close();
        try {
            await server?.close();
            await session?.stop();
        }
        catch (err) {
            code = 1;
            record = { ...record, state: "failed", error: `Shutdown failed: ${String(err)}` };
            process.stderr.write(`${record.error}\n`);
        }
        process.off("SIGTERM", signal);
        process.off("SIGINT", signal);
        await save({
            state: code ? "failed" : "stopped",
            url: undefined, token: undefined, stoppedAt: new Date().toISOString(),
        });
    }
    return code;
}
export async function runInstanceCommand(opts) {
    const action = opts.vmAction;
    if (action === "start") {
        const record = await startInstance(opts);
        process.stdout.write(`${record.name}\n`);
        return 0;
    }
    if (action === "list") {
        const records = await listInstances();
        for (const record of records) {
            let state = record.state;
            if (state === "running") {
                try {
                    await instanceRequest(record, "status");
                }
                catch {
                    state = "unreachable";
                }
            }
            process.stdout.write(`${record.name}\t${state}\t${record.distro}\t${record.workdir ?? "(no mount)"}\n`);
        }
        if (!records.length)
            process.stdout.write("No VM instances.\n");
        return 0;
    }
    const record = await readInstance(opts.instanceName);
    if (action === "status") {
        let live;
        let error;
        if (record.state === "running") {
            try {
                live = await instanceRequest(record, "status");
            }
            catch (err) {
                error = `Supervisor unreachable: ${String(err)}`;
            }
        }
        process.stdout.write(JSON.stringify({
            ...publicInstance(record), ...(error ? { state: "unreachable", error } : {}), live,
        }, null, 2) + "\n");
        return error ? 1 : 0;
    }
    if (action === "rm") {
        if (record.state === "running" || record.state === "starting" || pidAlive(record.pid)) {
            throw new Error("Cannot remove a live instance. Stop it first.");
        }
        await fsp.rm(instanceDir(record.name), { recursive: true });
        return 0;
    }
    if (action === "attach") {
        await instanceRequest(record, "status");
        return attachConsole({ url: record.url, token: record.token });
    }
    if (action === "stop") {
        if (record.state === "stopped")
            return 0;
        await instanceRequest(record, "shutdown", { discard: opts.discard });
        const deadline = Date.now() + 15_000;
        while (Date.now() < deadline) {
            const current = await readInstance(record.name);
            if (current.state === "stopped")
                return 0;
            if (current.state === "failed")
                throw new Error(current.error ?? "VM shutdown failed.");
            await delay(100);
        }
        throw new Error("Shutdown requested but not yet confirmed. Check vm status; no process was force-killed.");
    }
    if (action === "exec") {
        const [cmd, ...args] = opts.command;
        const result = await instanceRequest(record, "exec", { cmd, args }, 300_000);
        process.stdout.write(result.stdout);
        process.stderr.write(result.stderr);
        return result.exitCode;
    }
    if (action === "logs") {
        const result = await instanceRequest(record, "console-output");
        process.stdout.write(result.output);
        return 0;
    }
    const result = await instanceRequest(record, action, action === "commit" ? {} : undefined);
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    return 0;
}
//# sourceMappingURL=manager.js.map