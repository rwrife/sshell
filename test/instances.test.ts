import { execFile, spawn } from "node:child_process";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseCliArgs } from "../src/cli.js";
import { InstanceConsole } from "../src/instances/console.js";
import { instanceDir, listInstances, readInstance, reserveInstance } from "../src/instances/registry.js";

const exec = promisify(execFile);
const cliPath = path.resolve("dist/cli.js");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("managed VM arguments", () => {
  it("drains detached console output with an exact 256 KiB replay bound", async () => {
    const console = new InstanceConsole({
      output: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Buffer.alloc(300 * 1024, "x"));
          controller.close();
        },
      }),
      ended: Promise.resolve({ type: "exit", code: 9 }),
      write: async () => {},
      resize: () => {},
    });
    expect(await console.ended).toBe(9);
    expect(Buffer.byteLength(console.output())).toBe(256 * 1024);
  });

  it("supports generated and optional named instances without changing ephemeral defaults", () => {
    expect(parseCliArgs([]).background).toBe(false);
    expect(parseCliArgs(["-d", "--name", "dev", "--no-mount"]).instanceName).toBe("dev");
    expect(parseCliArgs(["vm", "start"]).vmAction).toBe("start");
    expect(parseCliArgs(["vm", "attach", "dev"]).instanceName).toBe("dev");
    expect(parseCliArgs(["vm", "exec", "dev", "--", "echo", "hi"]).command).toEqual(["echo", "hi"]);
    expect(parseCliArgs(["vm", "stop", "dev", "--discard"]).discard).toBe(true);
    for (const args of [
      ["--name", "../escape"], ["--name", "UPPER"], ["serve", "-d"],
      ["vm", "unknown"], ["vm", "attach"], ["vm", "exec", "dev"],
      ["vm", "list", "extra"], ["vm", "stop", "dev", "--", "oops"],
      ["--discard"], ["-d", "--dry-run"], ["vm", "list", "--name", "dev"],
    ]) expect(() => parseCliArgs(args)).toThrow();
  });
});

describe("managed VM registry and real detached lifecycle", () => {
  let dir: string;
  let previousRoot: string | undefined;
  const cli = (...args: string[]) => exec(process.execPath, [cliPath, ...args], {
    env: process.env, timeout: 90_000, maxBuffer: 2 * 1024 * 1024,
  });

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), "sshell-instances-"));
    previousRoot = process.env.SSHELL_INSTANCE_DIR;
    process.env.SSHELL_INSTANCE_DIR = path.join(dir, "instances");
  });

  afterEach(async () => {
    try {
      for (const record of await listInstances()) {
        if (record.state === "running") await cli("vm", "stop", record.name, "--discard");
      }
    } finally {
      if (previousRoot === undefined) delete process.env.SSHELL_INSTANCE_DIR;
      else process.env.SSHELL_INSTANCE_DIR = previousRoot;
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it("reserves names atomically and keeps owner-only records", async () => {
    const results = await Promise.allSettled([
      reserveInstance({ name: "same", distro: "alpine" }),
      reserveInstance({ name: "same", distro: "alpine" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    const generated = await reserveInstance({ distro: "alpine" });
    expect(generated.name).toMatch(/^vm-[a-f0-9]{12}$/);
    if (process.platform !== "win32") {
      expect((await fsp.stat(instanceDir("same"))).mode & 0o777).toBe(0o700);
      expect((await fsp.stat(path.join(instanceDir("same"), "instance.json"))).mode & 0o777).toBe(0o600);
    }
  });

  it("survives launcher exit, reattaches to the same PTY, protects CoW, and detects crashes", async () => {
    const started = await cli("-d", "--name", "dev", "--memory", "512m", "--net", "none", "--mount", dir, "--env", "INSTANCE_TEST_TOKEN=test-runtime-value");
    expect(started.stdout.trim()).toBe("dev");
    const record = await readInstance("dev");
    expect(record.state).toBe("running");
    expect(record.pid).not.toBe(process.pid);
    expect(await fsp.readFile(path.join(instanceDir("dev"), "instance.json"), "utf8")).not.toContain("test-runtime-value");
    const status = JSON.parse((await cli("vm", "status", "dev")).stdout);
    expect(status.live.memoryMiB).toBe(512);
    expect(status.live.netMode).toBe("none");
    expect(status.token).toBeUndefined();
    expect((await cli("vm", "list")).stdout).toContain("dev\trunning");
    await expect(cli("-d", "--name", "dev", "--no-mount")).rejects.toThrow();
    await expect(cli("vm", "rm", "dev")).rejects.toThrow();

    const connect = (token = record.token!, headers: Record<string, string> = {}): Promise<Duplex> => new Promise((resolve, reject) => {
      const req = http.request(`${record.url}/__sshell/console`, {
        headers: { Authorization: `Bearer ${token}`, Connection: "Upgrade", Upgrade: "sshell-console", ...headers },
      });
      req.once("upgrade", (_res, socket) => resolve(socket));
      req.once("response", (res) => { res.resume(); reject(new Error(String(res.statusCode))); });
      req.once("error", reject);
      req.end();
    });
    const waitFor = async (check: () => boolean) => {
      const deadline = Date.now() + 10_000;
      while (!check() && Date.now() < deadline) await sleep(20);
      expect(check()).toBe(true);
    };
    await expect(connect("wrong-token")).rejects.toThrow("401");
    await expect(connect("wrong-token", { Cookie: "sshell_token=%" })).rejects.toThrow("400");
    let socket = await connect();
    let output = "";
    socket.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    try {
      await expect(connect()).rejects.toThrow("409");
      socket.write(JSON.stringify({ input: Buffer.from("export SHELL_SURVIVES=reattach-ok\n").toString("base64") }) + "\n");
      await waitFor(() => output.includes("SHELL_SURVIVES"));
    } finally {
      socket.destroy();
    }
    await sleep(100);
    socket = await connect();
    output = "";
    socket.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    try {
      socket.write(JSON.stringify({ cols: 99, rows: 33 }) + "\n");
      socket.write(JSON.stringify({ input: Buffer.from('printf "\\nvalue=%s\\n" "$SHELL_SURVIVES"; stty size\n').toString("base64") }) + "\n");
      await waitFor(() => output.includes("value=reattach-ok") && output.includes("33 99"));
    } finally {
      socket.destroy();
    }
    await sleep(100);
    await new Promise<void>((resolve, reject) => {
      const attaching = spawn(process.execPath, [cliPath, "vm", "attach", "dev"], {
        env: process.env, stdio: ["pipe", "pipe", "pipe"],
      });
      let stderr = "";
      attaching.stdout.resume();
      attaching.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
      attaching.once("error", reject);
      attaching.once("exit", (code) => {
        if (code !== 0 || !stderr.includes("VM is still running")) reject(new Error(stderr));
        else resolve();
      });
      attaching.stdin.end("\x1d");
    });
    const edit = await cli("vm", "exec", "dev", "--", "/bin/sh", "-c", "echo background > draft.txt; echo $INSTANCE_TEST_TOKEN");
    expect(edit.stdout.trim()).toBe("test-runtime-value");
    await expect(fsp.stat(path.join(dir, "draft.txt"))).rejects.toThrow();
    expect((await cli("vm", "diff", "dev")).stdout).toContain("background");
    await expect(cli("vm", "stop", "dev")).rejects.toThrow(/uncommitted/);
    expect((await readInstance("dev")).state).toBe("running");
    await cli("vm", "commit", "dev");
    expect(await fsp.readFile(path.join(dir, "draft.txt"), "utf8")).toBe("background\n");
    expect((await cli("vm", "logs", "dev")).stdout).toContain("value=reattach-ok");
    const generated = (await cli("vm", "start", "--no-mount", "--memory", "512m", "--", "/bin/sh", "-c", "exit 7")).stdout.trim();
    expect(generated).toMatch(/^vm-[a-f0-9]{12}$/);
    await sleep(100);
    const warmStatus = JSON.parse((await cli("vm", "status", generated)).stdout);
    expect(warmStatus.state).toBe("running");
    expect(warmStatus.consoleExitCode).toBe(7);
    expect(warmStatus.live.mounted).toBe(false);
    expect((await cli("vm", "list")).stdout).toContain("dev\trunning");
    expect(warmStatus.pid).not.toBe(record.pid);
    expect((await cli("vm", "exec", generated, "--", "echo", "still-warm")).stdout).toContain("still-warm");
    const crashed = await readInstance(generated);
    process.kill(crashed.pid, "SIGKILL");
    await waitFor(() => {
      try { process.kill(crashed.pid, 0); return false; } catch { return true; }
    });
    expect((await readInstance(generated)).state).toBe("failed");
    expect((await cli("vm", "status", generated)).stdout).toContain("unexpectedly");
    await cli("vm", "rm", generated);
    expect((await cli("vm", "exec", "dev", "--", "echo", "independent")).stdout).toContain("independent");
    await expect(cli("vm", "exec", "dev", "--", "/bin/sh", "-c", "exit 11")).rejects.toMatchObject({ code: 11 });
    await cli("vm", "exec", "dev", "--", "/bin/sh", "-c", "echo discarded > discarded.txt");
    await cli("vm", "stop", "dev", "--discard");
    expect((await readInstance("dev")).state).toBe("stopped");
    await expect(fsp.stat(path.join(dir, "discarded.txt"))).rejects.toThrow();
    await cli("vm", "rm", "dev");
  }, 120_000);

  it("reports startup errors and stops a partially booted supervisor", async () => {
    const occupied = http.createServer();
    await new Promise<void>((resolve) => occupied.listen(0, "127.0.0.1", resolve));
    try {
      const address = occupied.address();
      if (!address || typeof address === "string") throw new Error("Missing test listener port");
      await expect(cli("vm", "start", "--name", "failed", "--no-mount", "--memory", "512m",
        "--forward", `${address.port}:8080`)).rejects.toThrow();
      const record = await readInstance("failed");
      expect(record.state).toBe("failed");
      expect(record.error).toMatch(/EADDRINUSE|address already in use/);
      await cli("vm", "rm", "failed");
    } finally {
      await new Promise<void>((resolve, reject) => occupied.close((err) => err ? reject(err) : resolve()));
    }
  }, 60_000);
});
