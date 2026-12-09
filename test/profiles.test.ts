import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadProjectProfiles, parseProjectProfiles } from "../src/profiles/config.js";

describe("project profile configuration", () => {
  it("loads versioned profiles with supported options", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "vesyx-profile-"));
    try {
      const file = path.join(dir, "vesyx.json");
      const config = { version: 1, profiles: { offline: {
        distro: "alpine", cpus: 1, memoryMiB: 2048, netMode: "none", mount: false,
        presets: ["node"], forwards: ["3000:8080"], command: ["echo", ""],
        useCache: false, rebuildCache: false,
      }, test: { mount: "project" } } };
      await writeFile(file, JSON.stringify(config));
      expect(await loadProjectProfiles(file)).toEqual(config);
      await expect(loadProjectProfiles(path.join(dir, "missing.json"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects malformed or unsupported configuration", () => {
    expect(() => parseProjectProfiles('{"password":"secret"')).toThrow("not valid JSON");
    expect(() => parseProjectProfiles('{"password":"secret"')).not.toThrow(/secret/);
    expect(() => parseProjectProfiles('{"version":2,"profiles":{}}')).toThrow(/version/);
    expect(() => parseProjectProfiles('{"version":1,"profiles":[],"other":true}')).toThrow(/unknown field/);
    expect(() => parseProjectProfiles('{"version":1,"profiles":{"":{}}}')).toThrow(/names/);
  });

  it.each([
    [{ distro: "ubuntu" }, /distro/], [{ cpus: 0 }, /CPU/], [{ memoryMiB: 32 }, /memory/i],
    [{ netMode: "offline" }, /netMode/], [{ mount: true }, /mount/],
    [{ presets: ["missing-preset"] }, /preset/i], [{ forwards: ["invalid"] }, /forward/i],
    [{ command: [] }, /command/], [{ command: [""] }, /command/], [{ useCache: "no" }, /useCache/], [{ env: {} }, /unknown field/],
  ])("rejects invalid profile fields %#", (value, message) => {
    expect(() => parseProjectProfiles(JSON.stringify({ version: 1, profiles: { test: value } }))).toThrow(message);
  });
});
