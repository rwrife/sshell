import fsp from "node:fs/promises";
import path from "node:path";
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
    expect(workflow).toContain("status=$?");
    expect(workflow).toContain("For untrusted pull requests, keep secrets out");
  });

  it("documents supported runner environments", async () => {
    const doc = await fsp.readFile(DOC_PATH, "utf8");

    expect(doc).toContain("ubuntu-latest");
    expect(doc).toContain("macos-latest");
    expect(doc).toContain("windows-latest");
    expect(doc).toContain("do **not** inject secrets");
  });
});
