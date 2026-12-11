import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");
const WORKFLOW_PATH = path.join(
  ROOT,
  "examples",
  "ci",
  "github-actions-disposable-sandbox.yml",
);
const DOC_PATH = path.join(ROOT, "docs", "ci-disposable-sandbox.md");

describe("disposable CI sandbox example", () => {
  it("includes safety controls, cache hints, and artifact upload", async () => {
    const workflow = await fsp.readFile(WORKFLOW_PATH, "utf8");

    expect(workflow).toContain("actions/cache@v4");
    expect(workflow).toContain("actions/upload-artifact@v4");
    expect(workflow).toContain("if: always()");
    expect(workflow).toContain("vesyx --no-net --dry-run");
    expect(workflow).toContain("persist-credentials: false");
    expect(workflow).toContain("~/.cache/unkernel");
    expect(workflow).toContain("github:rwrife/vesyx#143ed9a2628caa59592117a995a9d364f7fa4217");
    expect(workflow).not.toContain("npm ci");
    expect(workflow).toContain("status=$?");
    expect(workflow).toContain("For untrusted pull requests, keep secrets out");
  });

  it("documents supported runner environments", async () => {
    const doc = await fsp.readFile(DOC_PATH, "utf8");

    expect(doc).toContain("ubuntu-latest");
    expect(doc).toContain("macos-latest");
    expect(doc).toContain("windows-latest");
    expect(doc).toContain("do **not** inject secrets");
    expect(doc).toContain("guest output and change summaries");
  });

  it("runs the example without committing changes and propagates guest failures", async () => {
    const workflow = await fsp.readFile(WORKFLOW_PATH, "utf8");
    const command = workflow.match(/-- sh -c '([^']+)'/)?.[1];
    expect(command).toBeDefined();
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "vesyx-ci-example-"));
    try {
      for (const status of [0, 17]) {
        const result = spawnSync(process.execPath, [
          path.join(ROOT, "dist", "cli.js"),
          "--mount", dir, "--no-net", "--dry-run", "--", "sh", "-c",
          `${command}; exit ${status}`,
        ], { encoding: "utf8", timeout: 120_000 });
        expect(result.error).toBeUndefined();
        expect(result.status, result.stderr).toBe(status);
        expect(result.stdout).toContain("ci-sandbox-example.txt");
        await expect(fsp.stat(path.join(dir, "ci-sandbox-example.txt")))
          .rejects.toMatchObject({ code: "ENOENT" });
      }
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  }, 250_000);
});
