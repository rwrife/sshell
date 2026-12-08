import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const npmCli = process.env.npm_execpath;
assert.ok(npmCli, "Run this check with npm run test:package");
const temp = await fs.mkdtemp(path.join(os.tmpdir(), "vesyx-package-"));
const npm = (...args) => execFileSync(process.execPath, [npmCli, ...args], {
  cwd: root,
  encoding: "utf8",
  maxBuffer: 16 * 1024 * 1024,
});

try {
  const [packed] = JSON.parse(npm("pack", "--json", "--pack-destination", temp));
  const files = new Set(packed.files.map((file) => file.path));
  for (const required of ["dist/index.js", "dist/index.d.ts", "dist/cli.js", "assets/hero.png"]) {
    assert.ok(files.has(required), `Package is missing ${required}`);
  }
  assert.ok(!files.has("dist/bundle.cjs"), "SEA bundle must not ship in the npm package");
  assert.ok(!files.has("dist/sea-prep.blob"), "SEA blob must not ship in the npm package");

  npm("install", "--prefix", temp, "--ignore-scripts", "--no-audit", "--no-fund",
    path.join(temp, packed.filename));
  const installed = JSON.parse(await fs.readFile(
    path.join(temp, "node_modules/vesyx/package.json"), "utf8"));
  assert.deepEqual(installed.bin, { vesyx: "dist/cli.js", ves: "dist/cli.js" });
  for (const bin of ["vesyx", "ves"]) {
    assert.equal(npm("exec", "--prefix", temp, "--offline", "--", bin, "--version").trim(),
      `vesyx ${packed.version}`);
    assert.match(npm("exec", "--prefix", temp, "--offline", "--", bin, "--help"), /vesyx/);
  }

  const consumer = path.join(temp, "consumer.mts");
  await fs.writeFile(consumer, `
import assert from "node:assert/strict";
import { SandboxSession, type SandboxSessionOptions } from "vesyx";
const options: SandboxSessionOptions = {
  distro: "alpine", netMode: "none", cpus: 1, memoryMiB: 2048,
};
const session = await SandboxSession.start(options);
try {
  const result = await session.exec("/bin/sh", ["-c", "printf packaged-sdk"]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "packaged-sdk");
} finally {
  await session.stop();
}
`);
  execFileSync(process.execPath, [
    path.join(root, "node_modules/typescript/bin/tsc"),
    "--noEmit", "--strict", "--skipLibCheck", "--esModuleInterop",
    "--target", "ES2022", "--module", "NodeNext", "--moduleResolution", "NodeNext",
    "--typeRoots", path.join(root, "node_modules/@types"), consumer,
  ], { cwd: temp, stdio: "inherit" });
  execFileSync(process.execPath, [consumer], { cwd: temp, stdio: "inherit" });
  console.log(`Package smoke test passed: ${packed.filename} (both CLI aliases, SDK types and live VM)`);
} finally {
  await fs.rm(temp, { recursive: true, force: true });
}
