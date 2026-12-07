import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startExplorerApp, type RunningExplorerApp } from "../src/apps/explorer/index.js";
import { startNotesApp, type RunningNotesApp } from "../src/apps/notes/index.js";
import { generateAppIconPng } from "../src/apps/notes/pwa.js";
import { parseForwardSpec } from "../src/backend/forward.js";
import { parseCliArgs } from "../src/cli.js";
import {
  forwardMcpToLiveSession,
  handleMcpMessage,
} from "../src/control/mcp.js";
import { readActiveSession } from "../src/control/session-file.js";

describe("port forward & subcommand CLI parsing", () => {
  it("parses --forward specs cleanly", () => {
    expect(parseForwardSpec("3000:8080")).toEqual({
      hostPort: 3000,
      guestPort: 8080,
    });
    expect(parseForwardSpec("8080")).toEqual({
      hostPort: 8080,
      guestPort: 8080,
    });
    expect(parseForwardSpec("0:8080")).toEqual({
      hostPort: 0,
      guestPort: 8080,
    });
    expect(() => parseForwardSpec("bad")).toThrow(/Invalid port forward/);
  });

  it("parses app notes, serve, mcp subcommands and --forward flags", () => {
    const appOpts = parseCliArgs([
      "app",
      "notes",
      "--workdir",
      "./notes",
      "--port",
      "4123",
      "--no-open",
    ]);
    expect(appOpts.mode).toBe("app");
    expect(appOpts.appName).toBe("notes");
    expect(appOpts.port).toBe(4123);
    expect(appOpts.noOpen).toBe(true);

    const aliasOpts = parseCliArgs(["notes", "--no-open"]);
    expect(aliasOpts.mode).toBe("app");
    expect(aliasOpts.appName).toBe("notes");
    expect(parseCliArgs(["explorer", "install"]).appName).toBe("explorer");
    expect(parseCliArgs(["app", "explorer", "--no-open"]).noOpen).toBe(true);

    const serveOpts = parseCliArgs([
      "serve",
      "--forward",
      "3000:3000",
      "--forward",
      "5432",
    ]);
    expect(serveOpts.mode).toBe("serve");
    expect(serveOpts.forwards).toEqual([
      { hostPort: 3000, guestPort: 3000 },
      { hostPort: 5432, guestPort: 5432 },
    ]);

    const mcpOpts = parseCliArgs([
      "mcp",
      "--net",
      "--attach",
      "--url",
      "http://127.0.0.1:4321/__vesyx/mcp",
      "--token",
      "secret",
    ]);
    expect(mcpOpts.mode).toBe("mcp");
    expect(mcpOpts.enableNet).toBe(true);
    expect(mcpOpts.attach).toBe(true);
    expect(mcpOpts.mcpUrl).toBe("http://127.0.0.1:4321/__vesyx/mcp");
    expect(mcpOpts.mcpToken).toBe("secret");
  });
});

describe("Note Taker sandboxed app, Control API & MCP integration", () => {
  let hostDir: string;
  let app: RunningNotesApp | undefined;

  beforeEach(async () => {
    hostDir = await fsp.mkdtemp(path.join(os.tmpdir(), "vesyx-notes-e2e-"));
    await fsp.writeFile(
      path.join(hostDir, "welcome.md"),
      "# Host Welcome\n\nExisting note on host disk.\n",
    );
    await fsp.writeFile(
      path.join(hostDir, "ignore.txt"),
      "Not a markdown note.\n",
    );
  });

  afterEach(async () => {
    if (app) {
      await app.stop();
      app = undefined;
    }
    await fsp.rm(hostDir, { recursive: true, force: true });
  });

  it(
    "boots real offline Linux VM, serves Note Taker over vsock, enforces CoW, commits selectively, and serves MCP tools",
    async () => {
      const sessionDir = await fsp.mkdtemp(
        path.join(os.tmpdir(), "vesyx-session-reg-"),
      );
      try {
        app = await startNotesApp({
          workdir: hostDir,
          distro: "alpine",
          enableNet: false,
          port: 0,
          noOpen: true,
          registerSession: true,
          sessionDir,
        });

        // Session file auto-discovery works
        const active = await readActiveSession(sessionDir);
        expect(active).not.toBeNull();
        expect(active?.mcpUrl).toBe(app.server.mcpUrl);
        expect(active?.token).toBe(app.server.token);

        // External MCP client talks to the live Note Taker VM over HTTP /__vesyx/mcp
        // using only session.json auto-discovery (exactly what `vesyx mcp --attach` does)
        const bridgeInit = await forwardMcpToLiveSession(
          { jsonrpc: "2.0", id: 101, method: "initialize" },
          { sessionDir },
        );
        expect(
          (bridgeInit?.result as { serverInfo: { name: string } }).serverInfo
            .name,
        ).toBe("vesyx");

        const bridgeTools = await forwardMcpToLiveSession(
          { jsonrpc: "2.0", id: 102, method: "tools/list" },
          { sessionDir },
        );
        const toolNames = (
          bridgeTools?.result as { tools: Array<{ name: string }> }
        ).tools.map((t) => t.name);
        expect(toolNames).toContain("sandbox_exec");
        expect(toolNames).toContain("sandbox_write_file");
        expect(toolNames).toContain("sandbox_list_files");
        expect(toolNames).toContain("sandbox_status");

        // External agent writes a note via MCP -> immediately visible in Note Taker API!
        const writeViaMcp = await forwardMcpToLiveSession(
          {
            jsonrpc: "2.0",
            id: 103,
            method: "tools/call",
            params: {
              name: "sandbox_write_file",
              arguments: {
                path: "agent-draft.md",
                content: "# From External Agent\n\nWritten over local MCP.\n",
              },
            },
          },
          { sessionDir },
        );
        expect(writeViaMcp?.error).toBeUndefined();

        const agentNoteRes = await fetch(
          `${app.server.url}/api/note?path=agent-draft.md`,
        );
        expect(agentNoteRes.status).toBe(200);
        expect(await agentNoteRes.text()).toContain("Written over local MCP.");

        // MCP config endpoint returns copyable stdio + HTTP snippets
        const mcpCfgRes = await fetch(`${app.server.url}/__vesyx/mcp-config`, {
          headers: { Authorization: `Bearer ${app.server.token}` },
        });
        expect(mcpCfgRes.status).toBe(200);
        const mcpCfg = (await mcpCfgRes.json()) as {
          mcpUrl: string;
          stdioConfig: unknown;
          httpConfig: unknown;
        };
        expect(mcpCfg.mcpUrl).toContain("/__vesyx/mcp");
        expect(mcpCfg.stdioConfig).toEqual({
          mcpServers: {
            vesyx: { command: "vesyx", args: ["mcp", "--attach"] },
          },
        });
        expect(mcpCfg.httpConfig).toEqual({
          mcpServers: {
            vesyx: {
              url: app.server.mcpUrl,
              headers: { Authorization: `Bearer ${app.server.token}` },
            },
          },
        });
        const statusUrl = `${app.server.url}/__vesyx/status`;
        expect((await fetch(statusUrl, {
          headers: { "X-Vesyx-Token": app.server.token },
        })).status).toBe(200);
        const launchRes = await fetch(app.server.launchUrl, { redirect: "manual" });
        expect(launchRes.status).toBe(302);
        expect(launchRes.headers.get("set-cookie")).toContain("vesyx_token=");
        expect((await fetch(statusUrl, {
          headers: { Cookie: `vesyx_token=${encodeURIComponent(app.server.token)}` },
        })).status).toBe(200);

        // Clean up agent-draft.md before continuing remaining assertions
        await forwardMcpToLiveSession(
          {
            jsonrpc: "2.0",
            id: 104,
            method: "tools/call",
            params: {
              name: "sandbox_reset",
              arguments: { path: "agent-draft.md" },
            },
          },
          { sessionDir },
        );
      } finally {
        await fsp.rm(sessionDir, { recursive: true, force: true });
      }

      const base = app.server.url;
      const authHeaders = {
        Authorization: `Bearer ${app.server.token}`,
      };

      // 1. Serves HTML UX + PWA assets directly from inside the Linux VM
      const htmlRes = await fetch(`${base}/`);
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html).toContain("Vesyx Notes");
      expect(html).toContain("/manifest.webmanifest");

      const manifestRes = await fetch(`${base}/manifest.webmanifest`);
      expect(manifestRes.status).toBe(200);
      const manifest = (await manifestRes.json()) as {
        name: string;
        display: string;
        icons: unknown[];
      };
      expect(manifest.name).toBe("Vesyx Notes");
      expect(manifest.display).toBe("standalone");
      expect(manifest.icons.length).toBeGreaterThanOrEqual(2);

      const swRes = await fetch(`${base}/sw.js`);
      expect(swRes.status).toBe(200);
      expect(await swRes.text()).toContain("serviceWorker" in globalThis ? "fetch" : "fetch");

      const iconPngRes = await fetch(`${base}/icon-192.png`);
      expect(iconPngRes.status).toBe(200);
      const iconBytes = new Uint8Array(await iconPngRes.arrayBuffer());
      // Valid PNG signature: 89 50 4E 47
      expect(Array.from(iconBytes.subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);

      // 2. Guest VM info endpoint reports real Linux kernel
      const infoRes = await fetch(`${base}/api/info`);
      expect(infoRes.status).toBe(200);
      const info = (await infoRes.json()) as { kernel: string; workdir: string };
      expect(info.kernel).toContain("Linux");
      expect(info.workdir).toBe("/work");

      // 3. Lists existing host notes from /work
      const listRes = await fetch(`${base}/api/notes`);
      const list = (await listRes.json()) as Array<{ path: string; title: string }>;
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        path: "welcome.md",
        title: "Host Welcome",
      });

      // 4. Create a new note inside the sandbox — host disk must remain untouched!
      const putRes = await fetch(
        `${base}/api/note?path=${encodeURIComponent("ideas/roadmap.md")}`,
        {
          method: "PUT",
          body: "# Roadmap\n\nBuild native-feeling VM apps with vesyx.\n",
        },
      );
      expect(putRes.status).toBe(200);

      // Verify readable inside VM
      const readRes = await fetch(
        `${base}/api/note?path=${encodeURIComponent("ideas/roadmap.md")}`,
      );
      expect(await readRes.text()).toContain("Build native-feeling VM apps");

      // Verify NOT written to host disk yet
      await expect(
        fsp.stat(path.join(hostDir, "ideas", "roadmap.md")),
      ).rejects.toMatchObject({ code: "ENOENT" });

      // 5. Full-text search runs Linux grep inside VM
      const searchRes = await fetch(
        `${base}/api/search?q=${encodeURIComponent("native-feeling")}`,
      );
      const hits = (await searchRes.json()) as Array<{ path: string; text: string }>;
      expect(hits).toHaveLength(1);
      expect(hits[0].path).toBe("ideas/roadmap.md");

      // 6. Host Control API rejects unauthorized calls
      const unauthRes = await fetch(`${base}/__vesyx/changes`);
      expect(unauthRes.status).toBe(401);

      // 7. Authenticated Control API reports the CoW addition & unified diff
      const changesRes = await fetch(`${base}/__vesyx/changes`, {
        headers: authHeaders,
      });
      expect(changesRes.status).toBe(200);
      const changesPayload = (await changesRes.json()) as {
        changes: Array<{ path: string; kind: string }>;
      };
      expect(changesPayload.changes).toHaveLength(1);
      expect(changesPayload.changes[0]).toMatchObject({
        path: "ideas/roadmap.md",
        kind: "added",
      });

      const diffRes = await fetch(`${base}/__vesyx/diff`, {
        headers: authHeaders,
      });
      const diffPayload = (await diffRes.json()) as { diff: string };
      expect(diffPayload.diff).toContain("+Build native-feeling VM apps");

      // 8. Execute a command inside the live VM via Control API
      const execRes = await fetch(`${base}/__vesyx/exec`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ shell: "uname -s" }),
      });
      const execPayload = (await execRes.json()) as {
        stdout: string;
        exitCode: number;
      };
      expect(execPayload.exitCode).toBe(0);
      expect(execPayload.stdout.trim()).toBe("Linux");

      // 9. Commit selectively to host disk
      const commitRes = await fetch(`${base}/__vesyx/commit`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ paths: ["ideas/roadmap.md"] }),
      });
      expect(commitRes.status).toBe(200);
      expect(
        await fsp.readFile(path.join(hostDir, "ideas", "roadmap.md"), "utf8"),
      ).toContain("Build native-feeling VM apps");

      // Dirty list is now clean
      const afterCommitRes = await fetch(`${base}/__vesyx/changes`, {
        headers: authHeaders,
      });
      const afterCommit = (await afterCommitRes.json()) as { changes: unknown[] };
      expect(afterCommit.changes).toEqual([]);

      // 10. Delete welcome.md in VM, then discard/rollback via Control API
      const delRes = await fetch(`${base}/api/note?path=welcome.md`, {
        method: "DELETE",
      });
      expect(delRes.status).toBe(200);
      const missingRes = await fetch(`${base}/api/note?path=welcome.md`);
      expect(missingRes.status).toBe(404);

      const discardRes = await fetch(`${base}/__vesyx/discard`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ path: "welcome.md" }),
      });
      expect(discardRes.status).toBe(200);

      const restoredRes = await fetch(`${base}/api/note?path=welcome.md`);
      expect(restoredRes.status).toBe(200);
      expect(await restoredRes.text()).toContain("Host Welcome");

      // Revert an already-read modified file immediately, including size changes.
      for (const text of ["short", "# A much longer draft\n".repeat(20)]) {
        expect((await fetch(`${base}/api/note?path=welcome.md`, {
          method: "PUT", body: text,
        })).status).toBe(200);
        expect(await (await fetch(`${base}/api/note?path=welcome.md`)).text()).toBe(text);
        expect((await fetch(`${base}/__vesyx/discard`, {
          method: "POST", headers: authHeaders,
          body: JSON.stringify({ path: "welcome.md" }),
        })).status).toBe(200);
        expect(await (await fetch(`${base}/api/note?path=welcome.md`)).text()).toBe(
          "# Host Welcome\n\nExisting note on host disk.\n",
        );
      }

      // 11. MCP tool protocol works against the same live sandbox session
      const initMsg = await handleMcpMessage(app.session, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
      });

      expect((initMsg?.result as { serverInfo: { name: string } }).serverInfo.name).toBe(
        "vesyx",
      );

      const mcpExec = await handleMcpMessage(app.session, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "sandbox_exec",
          arguments: { command: "echo mcp-note > agent.md" },
        },
      });
      expect(mcpExec?.error).toBeUndefined();

      const mcpChanges = await handleMcpMessage(app.session, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "sandbox_changes", arguments: {} },
      });
      const mcpText = (
        mcpChanges?.result as { content: Array<{ text: string }> }
      ).content[0].text;
      expect(mcpText).toContain("agent.md");

      // 12. Hot-swap workdir via Control API rejects while uncommitted, then succeeds with force
      const secondDir = await fsp.mkdtemp(
        path.join(os.tmpdir(), "vesyx-notes-dir2-"),
      );
      try {
        await fsp.writeFile(
          path.join(secondDir, "second.md"),
          "# Second Workspace\n\nSwitched cleanly.\n",
        );

        const blockedSwitch = await fetch(`${base}/__vesyx/switch-workdir`, {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ path: secondDir }),
        });
        expect(blockedSwitch.status).toBe(409);

        const okSwitch = await fetch(`${base}/__vesyx/switch-workdir`, {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ path: secondDir, force: true }),
        });
        expect(okSwitch.status).toBe(200);

        const switchedNotesRes = await fetch(`${base}/api/notes`);
        const switchedNotes = (await switchedNotesRes.json()) as Array<{
          path: string;
          title: string;
        }>;
        expect(switchedNotes).toHaveLength(1);
        expect(switchedNotes[0]).toMatchObject({
          path: "second.md",
          title: "Second Workspace",
        });
      } finally {
        await fsp.rm(secondDir, { recursive: true, force: true });
      }
    },
    30_000,
  );
});

// Keep the demo VM tests in one file so Vitest runs them sequentially.
describe("separate Explorer demo", () => {
  it("browses, edits, previews, moves and deletes inside the VM, then reverts or commits", async () => {
    const hostDir = await fsp.mkdtemp(path.join(os.tmpdir(), "vesyx-explorer-e2e-"));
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
      const { url: base, token } = app.server;
      const request = (route: string, method = "GET", body?: string) => fetch(base + route, { method, body });
      const control = (route: string, body: object) => fetch(base + "/__vesyx/" + route, {
        method: "POST", headers: { Authorization: "Bearer " + token },
        body: JSON.stringify(body),
      });
      expect(await (await request("/")).text()).toContain("Vesyx Explorer");
      expect((await (await request("/manifest.webmanifest")).json()).name).toBe("Vesyx Explorer");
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
