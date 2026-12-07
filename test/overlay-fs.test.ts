import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { commitChanges, commitOverlay, ConflictError } from "../src/fs/commit.js";
import { OverlayFs, type OverlayChangeEvent } from "../src/fs/overlay-fs.js";

const enc = new TextEncoder();
const dec = new TextDecoder();

async function readOverlayText(fs: OverlayFs, guestPath: string): Promise<string> {
  const fh = await fs.open(guestPath, {
    read: true,
    write: false,
    truncate: false,
    append: false,
  });
  try {
    const chunks: Uint8Array[] = [];
    let offset = 0;
    while (true) {
      const chunk = await fh.read(offset, 4096);
      if (chunk.byteLength === 0) break;
      chunks.push(chunk);
      offset += chunk.byteLength;
    }
    const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
    const out = new Uint8Array(total);
    let pos = 0;
    for (const c of chunks) {
      out.set(c, pos);
      pos += c.byteLength;
    }
    return dec.decode(out);
  } finally {
    await fh.close?.();
  }
}

describe("OverlayFs", () => {
  let hostDir: string;

  beforeEach(async () => {
    hostDir = await fsp.mkdtemp(path.join(os.tmpdir(), "sshell-overlay-test-"));
    await fsp.writeFile(path.join(hostDir, "hello.txt"), "hello world\n");
    await fsp.mkdir(path.join(hostDir, "nested", "sub"), { recursive: true });
    await fsp.writeFile(path.join(hostDir, "nested", "a.txt"), "file A\n");
    await fsp.writeFile(path.join(hostDir, "nested", "sub", "b.txt"), "file B\n");
  });

  afterEach(async () => {
    await fsp.rm(hostDir, { recursive: true, force: true });
  });

  it("reads host files transparently without modifying host disk", async () => {
    const overlay = new OverlayFs(hostDir);
    expect(await readOverlayText(overlay, "/hello.txt")).toBe("hello world\n");
    expect(await readOverlayText(overlay, "/nested/sub/b.txt")).toBe("file B\n");

    const rootEntries = await overlay.readdir("/");
    expect(rootEntries.map((e) => e.name)).toEqual(["hello.txt", "nested"]);
    expect(await overlay.collectChanges()).toEqual([]);
  });

  it("copies up on write and keeps host disk untouched", async () => {
    const overlay = new OverlayFs(hostDir);

    const fh = await overlay.open("/hello.txt", {
      read: true,
      write: true,
      truncate: false,
      append: false,
    });
    await fh.write!(6, enc.encode("sshell!\n"));
    await fh.close?.();

    expect(await readOverlayText(overlay, "/hello.txt")).toBe("hello sshell!\n");
    // Host file must remain completely untouched
    expect(await fsp.readFile(path.join(hostDir, "hello.txt"), "utf8")).toBe(
      "hello world\n",
    );

    const changes = await overlay.collectChanges();
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      path: "hello.txt",
      kind: "modified",
      entryKind: "file",
    });
    expect(dec.decode(changes[0].originalContent)).toBe("hello world\n");
    expect(dec.decode(changes[0].content)).toBe("hello sshell!\n");
  });

  it("handles truncate open flag on lower files without touching host disk", async () => {
    const overlay = new OverlayFs(hostDir);

    const fh = await overlay.open("/hello.txt", {
      read: false,
      write: true,
      truncate: true,
      append: false,
    });
    await fh.write!(0, enc.encode("replaced"));
    await fh.close?.();

    expect(await readOverlayText(overlay, "/hello.txt")).toBe("replaced");
    expect(await fsp.readFile(path.join(hostDir, "hello.txt"), "utf8")).toBe(
      "hello world\n",
    );
  });

  it("hides deleted host files via tombstones in getattr, open, and readdir", async () => {
    const overlay = new OverlayFs(hostDir);

    await overlay.remove("/hello.txt", false);

    await expect(overlay.getattr("/hello.txt")).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      overlay.open("/hello.txt", {
        read: true,
        write: false,
        truncate: false,
        append: false,
      }),
    ).rejects.toMatchObject({ code: "ENOENT" });

    const rootEntries = await overlay.readdir("/");
    expect(rootEntries.map((e) => e.name)).toEqual(["nested"]);

    // Host file still exists
    expect(await fsp.readFile(path.join(hostDir, "hello.txt"), "utf8")).toBe(
      "hello world\n",
    );

    const changes = await overlay.collectChanges();
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      path: "hello.txt",
      kind: "deleted",
      entryKind: "file",
    });
  });

  it("allows recreating a previously deleted host file", async () => {
    const overlay = new OverlayFs(hostDir);

    await overlay.remove("/hello.txt", false);
    const created = await overlay.create("/hello.txt", 0o644);
    await created.write!(0, enc.encode("reborn\n"));
    await created.close?.();

    expect(await readOverlayText(overlay, "/hello.txt")).toBe("reborn\n");
    const rootEntries = await overlay.readdir("/");
    expect(rootEntries.map((e) => e.name)).toEqual(["hello.txt", "nested"]);

    const changes = await overlay.collectChanges();
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      path: "hello.txt",
      kind: "modified",
      entryKind: "file",
    });
    expect(dec.decode(changes[0].content)).toBe("reborn\n");
  });

  it("ignores transient files created and deleted in the same session", async () => {
    const overlay = new OverlayFs(hostDir);

    const f = await overlay.create("/temp.log", 0o644);
    await f.write!(0, enc.encode("transient"));
    await f.close?.();

    await overlay.remove("/temp.log", false);

    expect(await overlay.collectChanges()).toEqual([]);
  });

  it("merges, deduplicates, and sorts readdir entries across lower and upper", async () => {
    const overlay = new OverlayFs(hostDir);

    const f1 = await overlay.create("/alpha.txt", 0o644);
    await f1.write!(0, enc.encode("a"));
    const f2 = await overlay.create("/zeta.txt", 0o644);
    await f2.write!(0, enc.encode("z"));
    // Modify an existing lower file so it exists in both lower and upper
    const mod = await overlay.open("/hello.txt", {
      read: true,
      write: true,
      truncate: true,
      append: false,
    });
    await mod.write!(0, enc.encode("updated"));

    const entries = await overlay.readdir("/");
    expect(entries.map((e) => e.name)).toEqual([
      "alpha.txt",
      "hello.txt",
      "nested",
      "zeta.txt",
    ]);
  });

  it("supports nested directory renames without touching host disk", async () => {
    const overlay = new OverlayFs(hostDir);

    // Add an extra file inside /nested before renaming
    const extra = await overlay.create("/nested/c.txt", 0o644);
    await extra.write!(0, enc.encode("file C\n"));

    await overlay.rename("/nested", "/moved");

    // Old paths must be gone
    await expect(overlay.getattr("/nested")).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(overlay.getattr("/nested/a.txt")).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(overlay.getattr("/nested/sub/b.txt")).rejects.toMatchObject({
      code: "ENOENT",
    });

    // New paths must have all merged files
    expect(await readOverlayText(overlay, "/moved/a.txt")).toBe("file A\n");
    expect(await readOverlayText(overlay, "/moved/sub/b.txt")).toBe("file B\n");
    expect(await readOverlayText(overlay, "/moved/c.txt")).toBe("file C\n");

    // Host directory still intact
    expect(await fsp.readFile(path.join(hostDir, "nested", "a.txt"), "utf8")).toBe(
      "file A\n",
    );

    const changes = await overlay.collectChanges();
    const byPath = new Map(changes.map((c) => [c.path, c]));
    expect(byPath.get("moved/a.txt")?.kind).toBe("added");
    expect(byPath.get("moved/sub/b.txt")?.kind).toBe("added");
    expect(byPath.get("moved/c.txt")?.kind).toBe("added");
    expect(byPath.get("nested/a.txt")?.kind).toBe("deleted");
    expect(byPath.get("nested/sub/b.txt")?.kind).toBe("deleted");
    expect(byPath.get("nested/sub")?.kind).toBe("deleted");
    expect(byPath.get("nested")?.kind).toBe("deleted");
  });

  it("treats a recreated removed host directory as opaque (no lower bleed-through)", async () => {
    const origNestedMode = (await fsp.stat(path.join(hostDir, "nested"))).mode & 0o777;
    const overlay = new OverlayFs(hostDir);

    await overlay.remove("/nested/sub/b.txt", false);
    await overlay.remove("/nested/sub", true);
    await overlay.remove("/nested/a.txt", false);
    await overlay.remove("/nested", true);

    // Recreate /nested as a fresh empty directory with the same mode
    await overlay.mkdir("/nested", origNestedMode);
    expect(await overlay.readdir("/nested")).toEqual([]);
    await expect(overlay.getattr("/nested/a.txt")).rejects.toMatchObject({
      code: "ENOENT",
    });

    const newFile = await overlay.create("/nested/fresh.txt", 0o644);
    await newFile.write!(0, enc.encode("brand new"));

    const changes = await overlay.collectChanges();
    const byPath = new Map(changes.map((c) => [c.path, c]));
    expect(byPath.get("nested/fresh.txt")?.kind).toBe("added");
    expect(byPath.get("nested/a.txt")?.kind).toBe("deleted");
    expect(byPath.get("nested/sub/b.txt")?.kind).toBe("deleted");
    expect(byPath.get("nested/sub")?.kind).toBe("deleted");
    expect(byPath.has("nested")).toBe(false);
  });

  it("refuses rmdir on non-empty directories and refuses renaming a dir into itself", async () => {
    const overlay = new OverlayFs(hostDir);

    await expect(overlay.remove("/nested", true)).rejects.toMatchObject({
      code: "ENOTEMPTY",
    });
    await expect(overlay.rename("/nested", "/nested/sub/loop")).rejects.toMatchObject({
      code: "EINVAL",
    });
  });

  it("copies up on setattr (chmod) without modifying host permissions", async () => {
    const overlay = new OverlayFs(hostDir);
    await overlay.setattr("/hello.txt", { mode: 0o755 });

    const attr = await overlay.getattr("/hello.txt");
    expect((attr.mode ?? 0) & 0o777).toBe(0o755);

    const changes = await overlay.collectChanges();
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      path: "hello.txt",
      kind: "modified",
      entryKind: "file",
    });
    expect((changes[0].mode ?? 0) & 0o777).toBe(0o755);
  });

  it("handles rm -rf dir followed by creating a file at the same path without ENOTDIR on commit", async () => {
    const overlay = new OverlayFs(hostDir);

    await overlay.remove("/nested/sub/b.txt", false);
    await overlay.remove("/nested/sub", true);
    await overlay.remove("/nested/a.txt", false);
    await overlay.remove("/nested", true);

    const file = await overlay.create("/nested", 0o644);
    await file.write!(0, enc.encode("now a regular file\n"));
    await file.close?.();

    const changes = await overlay.collectChanges();
    expect(changes.map((c) => c.path)).toEqual(["nested"]);
    expect(changes[0]).toMatchObject({
      path: "nested",
      kind: "modified",
      entryKind: "file",
      previousEntryKind: "dir",
    });

    await commitChanges(hostDir, changes);
    expect(await fsp.readFile(path.join(hostDir, "nested"), "utf8")).toBe(
      "now a regular file\n",
    );
  });

  it("emits live change events and supports instant discardPath and reset", async () => {
    const overlay = new OverlayFs(hostDir);
    const events: OverlayChangeEvent[] = [];
    const unsub = overlay.onChange((ev) => events.push(ev));

    const f = await overlay.create("/draft.md", 0o644);
    await f.write!(0, enc.encode("# Draft\n"));
    await f.close?.();

    const mod = await overlay.open("/hello.txt", {
      read: true,
      write: true,
      truncate: true,
      append: false,
    });
    await mod.write!(0, enc.encode("changed\n"));
    await mod.close?.();

    expect(events.some((e) => e.type === "create" && e.path === "/draft.md")).toBe(
      true,
    );
    expect(events.some((e) => e.type === "write" && e.path === "/hello.txt")).toBe(
      true,
    );

    overlay.discardPath("hello.txt");
    expect(await overlay.readText("/hello.txt")).toBe("hello world\n");
    expect((await overlay.collectChanges()).map((c) => c.path)).toEqual([
      "draft.md",
    ]);

    overlay.reset();
    expect(await overlay.collectChanges()).toEqual([]);
    unsub();
  });

  it("enforces maxUpperBytes memory quota with ENOSPC", async () => {
    const overlay = new OverlayFs(hostDir, { maxUpperBytes: 100 });
    const f = await overlay.create("/big.bin", 0o644);
    await expect(f.write!(0, new Uint8Array(150))).rejects.toMatchObject({
      code: "ENOSPC",
    });
    expect(overlay.getStats().maxUpperBytes).toBe(100);
  });

  it("supports selective commitOverlay and detects external host conflicts", async () => {
    const overlay = new OverlayFs(hostDir);

    const a = await overlay.create("/a.md", 0o644);
    await a.write!(0, enc.encode("note A\n"));
    await a.close?.();

    const b = await overlay.create("/b.md", 0o644);
    await b.write!(0, enc.encode("note B\n"));
    await b.close?.();

    const mod = await overlay.open("/hello.txt", {
      read: true,
      write: true,
      truncate: true,
      append: false,
    });
    await mod.write!(0, enc.encode("sandbox edit\n"));
    await mod.close?.();

    // Commit only a.md
    const partial = await commitOverlay(overlay, { paths: ["a.md"] });
    expect(partial.committedPaths).toEqual(["a.md"]);
    expect(await fsp.readFile(path.join(hostDir, "a.md"), "utf8")).toBe(
      "note A\n",
    );
    await expect(fsp.stat(path.join(hostDir, "b.md"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect((await overlay.collectChanges()).map((c) => c.path)).toEqual([
      "b.md",
      "hello.txt",
    ]);

    // Simulate external modification to host hello.txt during session
    await fsp.writeFile(path.join(hostDir, "hello.txt"), "external host edit\n");

    const conflicts = await overlay.detectHostConflicts();
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].path).toBe("hello.txt");

    await expect(
      commitOverlay(overlay, { paths: ["hello.txt"] }),
    ).rejects.toThrow(ConflictError);

    // Force commit succeeds
    const forced = await commitOverlay(overlay, {
      paths: ["hello.txt"],
      force: true,
    });
    expect(forced.applied).toBe(1);
    expect(await fsp.readFile(path.join(hostDir, "hello.txt"), "utf8")).toBe(
      "sandbox edit\n",
    );
  });
});
