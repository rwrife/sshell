import crypto from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
export function instanceRoot() {
    return path.resolve(process.env.SSHELL_INSTANCE_DIR ?? path.join(os.homedir(), ".sshell", "instances"));
}
export function validateInstanceName(name) {
    if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(name)) {
        throw new Error("Instance names must be 1..63 lowercase letters, digits, underscores or hyphens, starting with a letter or digit.");
    }
    return name;
}
export function instanceDir(name) {
    return path.join(instanceRoot(), validateInstanceName(name));
}
export function pidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0)
        return false;
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (err) {
        if (err.code === "ESRCH")
            return false;
        if (err.code === "EPERM")
            return true;
        throw err;
    }
}
export async function writeInstance(record) {
    const dir = instanceDir(record.name);
    const tmp = path.join(dir, `record-${crypto.randomUUID()}.tmp`);
    try {
        await fsp.writeFile(tmp, JSON.stringify(record) + "\n", { mode: 0o600, flag: "wx" });
        await fsp.rename(tmp, path.join(dir, "instance.json"));
    }
    finally {
        await fsp.rm(tmp, { force: true });
    }
}
export async function reserveInstance(options) {
    const name = validateInstanceName(options.name ?? `vm-${crypto.randomBytes(6).toString("hex")}`);
    await fsp.mkdir(instanceRoot(), { recursive: true, mode: 0o700 });
    if (process.platform !== "win32")
        await fsp.chmod(instanceRoot(), 0o700);
    try {
        await fsp.mkdir(instanceDir(name), { mode: 0o700 });
    }
    catch (err) {
        if (err.code === "EEXIST") {
            throw new Error(`Instance "${name}" already exists. Use vm attach/status, or vm rm after stopping it.`);
        }
        throw err;
    }
    const record = {
        version: 1, name, pid: process.pid, state: "starting",
        createdAt: new Date().toISOString(), distro: options.distro,
        workdir: options.workdir,
    };
    await writeInstance(record);
    return record;
}
export async function readInstance(name) {
    const parsed = JSON.parse(await fsp.readFile(path.join(instanceDir(name), "instance.json"), "utf8"));
    if (parsed.version !== 1 || parsed.name !== name ||
        !Number.isInteger(parsed.pid) ||
        !["starting", "running", "stopped", "failed"].includes(parsed.state)) {
        throw new Error(`Invalid instance record for "${name}".`);
    }
    if ((parsed.state === "running" || parsed.state === "starting") &&
        parsed.pid !== 0 && !pidAlive(parsed.pid)) {
        return { ...parsed, state: "failed", error: "Supervisor exited unexpectedly; in-memory VM state was lost." };
    }
    return parsed;
}
export async function listInstances() {
    let entries;
    try {
        entries = await fsp.readdir(instanceRoot(), { withFileTypes: true });
    }
    catch (err) {
        if (err.code === "ENOENT")
            return [];
        throw err;
    }
    return Promise.all(entries.filter((e) => e.isDirectory()).map((e) => readInstance(e.name)));
}
export function publicInstance(record) {
    const { token, url, ...rest } = record;
    return rest;
}
//# sourceMappingURL=registry.js.map