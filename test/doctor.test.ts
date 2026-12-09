import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseCliArgs } from "../src/cli.js";
import { formatDoctorReport, runDoctor } from "../src/doctor.js";

describe("vesyx doctor", () => {
  let tmpRoot: string | undefined;

  afterEach(async () => {
    if (tmpRoot) await fsp.rm(tmpRoot, { recursive: true, force: true });
    tmpRoot = undefined;
  });

  it("reports required runtime failures and optional network warnings without exposing environment values", async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "vesyx-doctor-test-"));
    const secret = "doctor-test-secret-value";
    const report = await runDoctor({
      platform: "win32",
      nodeVersion: "20.11.0",
      baseImageCacheDir: path.join(tmpRoot, "base-cache"),
      cacheDir: path.join(tmpRoot, "cache"),
      lookupHost: async () => {
        throw new Error(secret);
      },
    });

    expect(report.ok).toBe(false);
    expect(report.checks.find(({ id }) => id === "node")?.status).toBe("fail");
    expect(report.checks.find(({ id }) => id === "platform")?.status).toBe("pass");
    expect(report.checks.find(({ id }) => id === "base-image-cache")?.status).toBe("pass");
    expect(report.checks.find(({ id }) => id === "preset-cache")?.status).toBe("pass");
    expect(report.checks.find(({ id }) => id === "network-dns")?.status).toBe("warn");
    expect(JSON.stringify(report)).not.toContain(secret);
    expect(formatDoctorReport(report)).toContain("One or more required runtime checks failed.");
  });

  it("reports a healthy runtime with optional capabilities as warnings only", async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "vesyx-doctor-test-"));
    const report = await runDoctor({
      platform: "linux",
      nodeVersion: "24.0.0",
      baseImageCacheDir: tmpRoot,
      cacheDir: tmpRoot,
      lookupHost: async () => [{ address: "127.0.0.1" }],
    });

    expect(report.ok).toBe(true);
    expect(report.checks.every(({ status }) => status === "pass")).toBe(true);
  });

  it("warns when a configured cache path is not a directory", async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "vesyx-doctor-test-"));
    const cacheFile = path.join(tmpRoot, "cache-file");
    await fsp.writeFile(cacheFile, "not a cache directory");
    const report = await runDoctor({
      platform: "linux",
      nodeVersion: "24.0.0",
      baseImageCacheDir: tmpRoot,
      cacheDir: cacheFile,
      lookupHost: async () => [],
    });

    expect(report.ok).toBe(true);
    expect(report.checks.find(({ id }) => id === "preset-cache")?.status).toBe("warn");
  });

  it("parses the JSON output mode only for doctor", () => {
    expect(parseCliArgs(["doctor", "--json"]).doctorJson).toBe(true);
    expect(() => parseCliArgs(["--json"])).toThrow("--json is only supported");
    expect(() => parseCliArgs(["doctor", "unexpected"])).toThrow("does not accept a command");
  });
});
