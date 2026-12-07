import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));

// CI runs on Windows, which has no host /bin/sh. Shell logic belongs inside a
// guest VM (SandboxSession.exec / `sshell vm exec`), never in a host child process.
const HOST_SHELL_SPAWN =
  /(?<![.\w])(spawn|spawnSync|execFile|execFileSync|execSync|exec)\(\s*["'`](?:\/usr)?(?:\/bin\/)?(?:ba|z|da)?sh["'`]/;

describe("test portability", () => {
  it("never spawns a host POSIX shell (breaks on Windows CI)", async () => {
    const offenders: string[] = [];
    for (const name of await fsp.readdir(testDir)) {
      if (!name.endsWith(".ts") || name === path.basename(fileURLToPath(import.meta.url))) continue;
      const lines = (await fsp.readFile(path.join(testDir, name), "utf8")).split("\n");
      lines.forEach((line, i) => {
        if (HOST_SHELL_SPAWN.test(line)) offenders.push(`${name}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it("detects host shell spawns but allows guest VM exec", () => {
    expect(HOST_SHELL_SPAWN.test('spawn("/bin/sh", ["-c", cmd])')).toBe(true);
    expect(HOST_SHELL_SPAWN.test("execFileSync('bash', ['-c', cmd])")).toBe(true);
    expect(HOST_SHELL_SPAWN.test('session.exec("/bin/sh", ["-c", cmd])')).toBe(false);
  });
});
