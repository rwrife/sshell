import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { startExplorerApp, type RunningExplorerApp } from "../src/apps/explorer/index.js";
import { generateAppIconPng } from "../src/apps/notes/pwa.js";

describe("separate Explorer demo", () => {
  it("browses, edits, previews, moves and deletes inside the VM, then reverts or commits", async () => {
    const hostDir = await fsp.mkdtemp(path.join(os.tmpdir(), "sshell-explorer-e2e-"));
    let app: RunningExplorerApp | undefined;
    try {
      await fsp.mkdir(path.join(hostDir, "original"));
      await fsp.writeFile(path.join(hostDir, "original", "hello.txt"), "Host text\n");
      await fsp.writeFile(path.join(hostDir, "picture.png"), generateAppIconPng(32));
      await fsp.writeFile(path.join(hostDir, "unknown.bin"), new Uint8Array([0, 1, 2]));
      await fsp.writeFile(path.join(hostDir, "oversized.txt"), Buffer.alloc(5 * 1024 * 1024 + 1, 65));
      await fsp.symlink(path.join(hostDir, "original"), path.join(hostDir, "link"), process.platform === "win32" ? "junction" : "dir");
      app = await startExplorerApp({
        workdir: hostDir, distro: "alpine", memoryMiB: 512, port: 0,
        noOpen: true, registerSession: false,
      });
      expect(app.session.memoryMiB).toBe(512);
      const base = app.server.url;
      const request = (route: string, method = "GET", body?: string) => fetch(base + route, { method, body });
      const control = (route: string, body: object) => fetch(base + "/__sshell/" + route, {
        method: "POST", headers: { Authorization: "Bearer " + app!.server.token },
        body: JSON.stringify(body),
      });
      expect(await (await request("/")).text()).toContain("SShell Explorer");
      expect((await (await request("/manifest.webmanifest")).json()).name).toBe("SShell Explorer");
      expect((await request("/api/note?path=readme.md", "PUT", "no")).status).toBe(404);
      const list = await (await request("/api/files")).json();
      expect(list).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: "original", kind: "dir" }),
        expect.objectContaining({ name: "picture.png", kind: "file" }),
        expect.objectContaining({ name: "link", kind: "symlink" }),
      ]));
      expect(await (await request("/api/files?path=original")).json()).toEqual([
        expect.objectContaining({ path: "original/hello.txt", size: 10 }),
      ]);
      const image = await request("/api/file?path=picture.png");
      expect(image.headers.get("content-type")).toBe("image/png");
      expect(new Uint8Array(await image.arrayBuffer())).toEqual(generateAppIconPng(32));
      expect((await request("/api/file?path=unknown.bin")).status).toBe(415);
      expect((await request("/api/file?path=oversized.txt")).status).toBe(413);
      expect((await request("/api/file?path=../outside.txt", "PUT", "blocked")).status).toBe(400);
      expect((await request("/api/files?path=link")).status).toBe(400);
      expect((await request("/api/file?path=link/hello.txt", "PUT", "blocked")).status).toBe(400);

      expect((await request("/api/file?path=original/hello.txt", "PUT", "VM edit\n")).status).toBe(200);
      expect(await fsp.readFile(path.join(hostDir, "original/hello.txt"), "utf8")).toBe("Host text\n");
      expect((await control("discard", { path: "original/hello.txt" })).status).toBe(200);
      expect(await (await request("/api/file?path=original/hello.txt")).text()).toBe("Host text\n");

      expect((await request("/api/directory?path=destination", "POST")).status).toBe(200);
      expect((await request("/api/directory?path=destination", "POST")).status).toBe(409);
      const name = 'a space "quote".txt';
      const encoded = encodeURIComponent(name);
      expect((await request("/api/file?create=1&path=" + encoded, "PUT", "New text\n")).status).toBe(200);
      expect((await request("/api/file?create=1&path=" + encoded, "PUT", "overwrite")).status).toBe(409);
      expect(await (await request("/api/files")).json()).toEqual(expect.arrayContaining([
        expect.objectContaining({ name }),
      ]));
      expect((await request("/api/move?from=" + encoded + "&to=destination/renamed.txt", "POST")).status).toBe(200);
      expect((await request("/api/move?from=original&to=destination/moved", "POST")).status).toBe(200);
      expect(await (await request("/api/file?path=destination/moved/hello.txt")).text()).toBe("Host text\n");
      expect((await request("/api/move?from=destination&to=destination/nested", "POST")).status).toBe(400);
      expect((await request("/api/file?path=destination", "DELETE")).status).toBe(200);
      expect((await request("/api/files?path=destination")).status).toBe(404);
      expect(await fsp.readFile(path.join(hostDir, "original/hello.txt"), "utf8")).toBe("Host text\n");
      expect((await control("discard", {})).status).toBe(200);
      expect(await (await request("/api/file?path=original/hello.txt")).text()).toBe("Host text\n");
      expect((await request("/api/file?path=" + encoded)).status).toBe(404);

      expect((await request("/api/directory?path=committed", "POST")).status).toBe(200);
      expect((await request("/api/file?path=committed/new.txt&create=1", "PUT", "Persisted\n")).status).toBe(200);
      expect((await control("commit", {})).status).toBe(200);
      expect(await fsp.readFile(path.join(hostDir, "committed/new.txt"), "utf8")).toBe("Persisted\n");
      expect((await request("/api/file?path=committed", "DELETE")).status).toBe(200);
      expect((await control("commit", {})).status).toBe(200);
      await expect(fsp.stat(path.join(hostDir, "committed"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await app?.stop();
      await fsp.rm(hostDir, { recursive: true, force: true });
    }
  }, 30_000);
});
