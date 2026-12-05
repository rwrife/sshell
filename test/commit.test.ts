import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseCliArgs, runCli } from "../src/cli.js";
import {
  atomicWriteFile,
  commitChanges,
  SecurityError,
} from "../src/fs/commit.js";
import {
  computeUnifiedDiff,
  formatChangesDiff,
  formatSummary,
  isBinaryBuffer,
} from "../src/fs/diff.js";
import { OverlayFs, type FsChange } from "../src/fs/overlay-fs.js";

const enc = new TextEncoder();

describe("commitChanges & security guards", () => {
  let hostDir: string;
  let outsideDir: string;

  beforeEach(async () => {
    hostDir = await fsp.mkdtemp(path.join(os.tmpdir(), "sshell-commit-host-"));
    outsideDir = await fsp.mkdtemp(
      path.join(os.tmpdir(), "sshell-commit-outside-"),
    );
    await fsp.writeFile(path.join(hostDir, "keep.txt"), "original\n");
    await fsp.mkdir(path.join(hostDir, "old-dir", "inner"), { recursive: true });
    await fsp.writeFile(
      path.join(hostDir, "old-dir", "inner", "gone.txt"),
      "bye\n",
    );
    await fsp.writeFile(path.join(outsideDir, "secret.txt"), "TOP SECRET\n");
  });

  afterEach(async () => {
    await fsp.rm(hostDir, { recursive: true, force: true });
    await fsp.rm(outsideDir, { recursive: true, force: true });
  });

  it("atomically writes and replaces files with no leftover temp files", async () => {
    const target = path.join(hostDir, "script.sh");
    await atomicWriteFile(target, enc.encode("#!/bin/sh\necho hi\n"), 0o755);

    expect(await fsp.readFile(target, "utf8")).toBe("#!/bin/sh\necho hi\n");
    if (process.platform !== "win32") {
      const st = await fsp.stat(target);
      expect(st.mode & 0o777).toBe(0o755);
    }

    // Overwrite atomically
    await atomicWriteFile(target, enc.encode("#!/bin/sh\necho updated\n"), 0o644);
    expect(await fsp.readFile(target, "utf8")).toBe("#!/bin/sh\necho updated\n");

    const entries = await fsp.readdir(hostDir);
    expect(entries.filter((e) => e.startsWith(".sshell-tmp-"))).toEqual([]);
  });

  it("commits additions, modifications, nested directory renames, and deletions end-to-end", async () => {
    const overlay = new OverlayFs(hostDir);

    // Add a new file
    const added = await overlay.create("/new-file.txt", 0o644);
    await added.write!(0, enc.encode("hello new\n"));

    // Modify existing file
    const mod = await overlay.open("/keep.txt", {
      read: true,
      write: true,
      truncate: true,
      append: false,
    });
    await mod.write!(0, enc.encode("modified\n"));

    // Rename nested directory
    await overlay.rename("/old-dir", "/renamed-dir");

    // Host disk is still untouched before commit
    expect(await fsp.readFile(path.join(hostDir, "keep.txt"), "utf8")).toBe(
      "original\n",
    );
    await expect(
      fsp.stat(path.join(hostDir, "new-file.txt")),
    ).rejects.toMatchObject({ code: "ENOENT" });

    const changes = await overlay.collectChanges();
    const result = await commitChanges(hostDir, changes);

    expect(result.applied).toBeGreaterThan(0);
    expect(await fsp.readFile(path.join(hostDir, "new-file.txt"), "utf8")).toBe(
      "hello new\n",
    );
    expect(await fsp.readFile(path.join(hostDir, "keep.txt"), "utf8")).toBe(
      "modified\n",
    );
    expect(
      await fsp.readFile(
        path.join(hostDir, "renamed-dir", "inner", "gone.txt"),
        "utf8",
      ),
    ).toBe("bye\n");
    await expect(fsp.stat(path.join(hostDir, "old-dir"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("rejects ../ path traversal attempts without modifying anything", async () => {
    const changes: FsChange[] = [
      {
        path: "legit.txt",
        guestPath: "/legit.txt",
        kind: "added",
        entryKind: "file",
        content: enc.encode("ok"),
      },
      {
        path: "../escape.txt",
        guestPath: "/../escape.txt",
        kind: "added",
        entryKind: "file",
        content: enc.encode("pwned"),
      },
    ];

    await expect(commitChanges(hostDir, changes)).rejects.toThrow(SecurityError);

    // Pre-validation must ensure even the earlier valid file was NOT written
    await expect(
      fsp.stat(path.join(hostDir, "legit.txt")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      fsp.stat(path.join(path.dirname(hostDir), "escape.txt")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("blocks writing through an existing host symlink directory escaping hostDir", async () => {
    await fsp.symlink(outsideDir, path.join(hostDir, "escape-dir"));

    const changes: FsChange[] = [
      {
        path: "escape-dir/pwned.txt",
        guestPath: "/escape-dir/pwned.txt",
        kind: "added",
        entryKind: "file",
        content: enc.encode("escaped!"),
      },
    ];

    await expect(commitChanges(hostDir, changes)).rejects.toThrow(SecurityError);
    await expect(
      fsp.stat(path.join(outsideDir, "pwned.txt")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("blocks overwriting a host symlink file pointing outside hostDir", async () => {
    const secretPath = path.join(outsideDir, "secret.txt");
    await fsp.symlink(secretPath, path.join(hostDir, "evil-link.txt"));

    const changes: FsChange[] = [
      {
        path: "evil-link.txt",
        guestPath: "/evil-link.txt",
        kind: "modified",
        entryKind: "file",
        content: enc.encode("OVERWRITTEN"),
      },
    ];

    await expect(commitChanges(hostDir, changes)).rejects.toThrow(SecurityError);
    expect(await fsp.readFile(secretPath, "utf8")).toBe("TOP SECRET\n");
  });

  it("blocks creating new symlinks targeting outside hostDir", async () => {
    const changes: FsChange[] = [
      {
        path: "bad-rel-link",
        guestPath: "/bad-rel-link",
        kind: "added",
        entryKind: "symlink",
        symlinkTarget: "../../etc/passwd",
      },
    ];

    await expect(commitChanges(hostDir, changes)).rejects.toThrow(SecurityError);

    const absChanges: FsChange[] = [
      {
        path: "bad-abs-link",
        guestPath: "/bad-abs-link",
        kind: "added",
        entryKind: "symlink",
        symlinkTarget: path.join(outsideDir, "secret.txt"),
      },
    ];

    await expect(commitChanges(hostDir, absChanges)).rejects.toThrow(
      SecurityError,
    );
  });

  it("handles replacing a file with a directory and vice versa", async () => {
    const changes: FsChange[] = [
      {
        path: "keep.txt",
        guestPath: "/keep.txt",
        kind: "modified",
        entryKind: "dir",
        previousEntryKind: "file",
        mode: 0o755,
      },
      {
        path: "keep.txt/child.txt",
        guestPath: "/keep.txt/child.txt",
        kind: "added",
        entryKind: "file",
        content: enc.encode("inside dir\n"),
      },
      {
        path: "old-dir",
        guestPath: "/old-dir",
        kind: "modified",
        entryKind: "file",
        previousEntryKind: "dir",
        content: enc.encode("now a file\n"),
      },
    ];

    await commitChanges(hostDir, changes);

    expect(
      await fsp.readFile(path.join(hostDir, "keep.txt", "child.txt"), "utf8"),
    ).toBe("inside dir\n");
    expect(await fsp.readFile(path.join(hostDir, "old-dir"), "utf8")).toBe(
      "now a file\n",
    );
  });
});

describe("diff formatting & binary detection", () => {
  it("formats summary and unified diffs while skipping binary payloads", () => {
    expect(formatSummary([], { color: false })).toBe("No changes made.");

    const changes: FsChange[] = [
      {
        path: "src/app.ts",
        guestPath: "/src/app.ts",
        kind: "modified",
        entryKind: "file",
        originalContent: enc.encode("line 1\nline 2\nline 3\n"),
        content: enc.encode("line 1\nline TWO\nline 3\n"),
      },
      {
        path: "logo.bin",
        guestPath: "/logo.bin",
        kind: "added",
        entryKind: "file",
        content: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]),
      },
    ];

    const summary = formatSummary(changes, { color: false });
    expect(summary).toContain("+ logo.bin (added)");
    expect(summary).toContain("~ src/app.ts (modified)");

    const diff = formatChangesDiff(changes, { color: false });
    expect(diff).toContain("--- a/src/app.ts");
    expect(diff).toContain("+++ b/src/app.ts");
    expect(diff).toContain("-line 2");
    expect(diff).toContain("+line TWO");
    expect(diff).toContain("Binary file logo.bin added (6 bytes)");

    expect(isBinaryBuffer(new Uint8Array([0x00, 0x01]))).toBe(true);
    expect(isBinaryBuffer(enc.encode("plain utf8 text\n"))).toBe(false);

    const unified = computeUnifiedDiff(
      "a\nb\nc\n",
      "a\nB\nc\n",
      "a/x",
      "b/x",
      { color: false },
    );
    expect(unified).toContain("@@ -1,3 +1,3 @@");
  });
});

describe("CLI parsing & lifecycle", () => {
  it("parses all CLI flags and passthrough commands", () => {
    const opts = parseCliArgs(
      [
        "--distro",
        "debian",
        "--net",
        "--dry-run",
        "--workdir",
        "./sub",
        "--",
        "ls",
        "-la",
        "--help",
      ],
      "/tmp/base",
    );

    expect(opts.distro).toBe("debian");
    expect(opts.enableNet).toBe(true);
    expect(opts.dryRun).toBe(true);
    expect(opts.autoDiscard).toBe(false);
    expect(opts.workdir).toBe(path.resolve("/tmp/base", "./sub"));
    expect(opts.command).toEqual(["ls", "-la", "--help"]);
    expect(opts.showHelp).toBe(false);
  });

  it("rejects invalid --distro values", () => {
    expect(() => parseCliArgs(["--distro", "arch"])).toThrow(/Invalid --distro/);
  });

  it("runs mock backend with --dry-run and --auto-discard without mutating host disk", async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "sshell-cli-test-"));
    try {
      await fsp.writeFile(path.join(dir, "a.txt"), "hello\n");

      const code = await runCli(["--workdir", dir, "--dry-run"], {
        backend: {
          async run({ fs }) {
            const fh = await fs.create("/created.txt", 0o644);
            await fh.write!(0, enc.encode("from sandbox\n"));
            await fh.close?.();
            return 0;
          },
        },
      });

      expect(code).toBe(0);
      await expect(
        fsp.stat(path.join(dir, "created.txt")),
      ).rejects.toMatchObject({ code: "ENOENT" });

      const discardCode = await runCli(["--workdir", dir, "--auto-discard"], {
        backend: {
          async run({ fs }) {
            await fs.remove("/a.txt", false);
            return 42;
          },
        },
      });

      expect(discardCode).toBe(42);
      expect(await fsp.readFile(path.join(dir, "a.txt"), "utf8")).toBe(
        "hello\n",
      );
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});
