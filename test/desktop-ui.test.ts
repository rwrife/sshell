import vm from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NOTES_APP_HTML } from "../src/apps/notes/ui.js";
import { EXPLORER_APP_HTML } from "../src/apps/explorer/ui.js";

class Element {
  value = "";
  textContent = "";
  disabled = false;
  checked = true;
  html = "";
  children: Element[] = [];
  private selectors = new Map<string, Element>();
  private listeners = new Map<string, () => void>();
  private classes = new Set<string>();
  onclick?: (event: { stopPropagation(): void }) => unknown;
  onchange?: () => void;
  className = "";
  style = {};
  classList = {
    add: (name: string) => this.classes.add(name),
    remove: (name: string) => this.classes.delete(name),
    contains: (name: string) => this.classes.has(name),
    toggle: (name: string, force = !this.classes.has(name)) => force ? this.classes.add(name) : this.classes.delete(name),
  };
  set innerHTML(html: string) { this.html = html; this.children = []; this.selectors.clear(); }
  appendChild(el: Element) { this.children.push(el); }
  querySelector(selector: string) {
    if (!this.selectors.has(selector)) this.selectors.set(selector, new Element());
    return this.selectors.get(selector)!;
  }
  addEventListener(name: string, fn: () => void) { this.listeners.set(name, fn); }
  dispatchEvent(event: { type: string }) { this.listeners.get(event.type)?.(); }
  click() { return this.onclick?.({ stopPropagation() {} }); }
  focus() {}
  select() {}
  setAttribute() {}
}

async function startUi(html = NOTES_APP_HTML, fileBytes?: Uint8Array) {
  vi.useFakeTimers();
  const elements = new Map<string, Element>();
  const element = (id: string) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id)!;
  };
  element("changesDrawer").classList.add("hidden");
  const original = "# Host note\n";
  let content = original;
  let writes = 0;
  let discardCount = 0;
  let holdWrite: Promise<void> | undefined;
  const calls: string[] = [];
  const fetch = async (url: string, options: { method?: string; body?: string } = {}) => {
    const method = options.method ?? "GET";
    const route = url.split("?")[0];
    calls.push(method + " " + route);
    if (route === "/api/files") return Response.json([{ path: "data.txt", name: "data.txt", title: "data.txt", kind: "file" }]);
    if (route === "/api/file") return new Response(fileBytes ?? new Uint8Array([0]), { headers: { "content-type": "text/plain; charset=utf-8" } });
    if (route === "/api/note") {
      if (method === "PUT") {
        writes++;
        await holdWrite;
        content = options.body!;
        return Response.json({ ok: true });
      }
      return new Response(content);
    }
    if (route === "/api/notes") return Response.json([{ path: "note.md", name: "note.md", title: "Note" }]);
    if (route === "/__sshell/changes") return Response.json({
      changes: content === original ? [] : [{ path: "note.md", kind: "modified" }],
      conflicts: [],
    });
    if (route === "/__sshell/discard") {
      discardCount++;
      content = original;
      return Response.json({ ok: true });
    }
    if (route === "/__sshell/status") return Response.json({ workdir: "/work" });
    if (route === "/api/info") return Response.json({ kernel: "Linux" });
    if (route === "/__sshell/diff") return Response.json({ diff: "-Host note\\n+Draft" });
    throw new Error("Unexpected request: " + url);
  };
  const script = html.match(/<script>([\s\S]*?)<\/script>/)![1];
  vm.runInNewContext(script, {
    document: { getElementById: element, createElement: () => new Element() },
    window: { addEventListener() {}, removeEventListener() {} },
    navigator: {},
    fetch, Response, TextDecoder, URL, Event,
    setTimeout, clearTimeout,
    EventSource: class { addEventListener() {} },
  });
  await vi.advanceTimersByTimeAsync(0);
  if (html === NOTES_APP_HTML) expect(element("mdInput").value).toBe(original);
  return {
    element, original, calls,
    get content() { return content; },
    get writes() { return writes; },
    get discardCount() { return discardCount; },
    edit(text: string) {
      element("mdInput").value = text;
      element("mdInput").dispatchEvent({ type: "input" });
    },
    async drawerRevert() {
      await element("changesPill").click();
      return element("changesList").children[0].querySelector('[data-action="discard"]').click();
    },
    holdNextWrite() {
      let release!: () => void;
      holdWrite = new Promise<void>((resolve) => { release = resolve; });
      return release;
    },
  };
}

afterEach(() => vi.useRealTimers());

describe("Notes diff drawer revert", () => {
  it("restores an autosaved note without re-saving stale editor text", async () => {
    const ui = await startUi();
    ui.edit("# Draft\n");
    await vi.advanceTimersByTimeAsync(330);
    expect(ui.content).toBe("# Draft\n");
    expect(ui.writes).toBe(1);
    await ui.drawerRevert();
    await vi.advanceTimersByTimeAsync(500);
    expect(ui.element("mdInput").value).toBe(ui.original);
    expect(ui.content).toBe(ui.original);
    expect(ui.writes).toBe(1);
    expect(ui.element("changesCountText").textContent).toBe("0 uncommitted");
  });

  describe("Explorer text preview", () => {
    it.each([
      new Uint8Array([0, 65, 66]),
      new Uint8Array([0xff, 0xfe, 65]),
    ])("shows an unsupported message for binary or invalid UTF-8 bytes", async (bytes) => {
      const ui = await startUi(EXPLORER_APP_HTML, bytes);
      await ui.element("noteList").children[0].click();
      expect(ui.element("mdInput").classList.contains("hidden")).toBe(true);
      expect(ui.element("mdPreview").textContent).toContain("binary or non-UTF-8");
    });
  });

  it("cancels a newer pending autosave when reverting an existing diff", async () => {
    const ui = await startUi();
    ui.edit("# First draft\n");
    await vi.advanceTimersByTimeAsync(330);
    ui.edit("# Pending draft\n");
    await ui.drawerRevert();
    await vi.advanceTimersByTimeAsync(500);
    expect(ui.content).toBe(ui.original);
    expect(ui.element("mdInput").value).toBe(ui.original);
    expect(ui.writes).toBe(1);
  });

  it("waits for an in-flight write before discarding and reloading", async () => {
    const ui = await startUi();
    ui.edit("# First draft\n");
    await vi.advanceTimersByTimeAsync(330);
    await ui.element("changesPill").click();
    const release = ui.holdNextWrite();
    ui.edit("# In flight\n");
    await vi.advanceTimersByTimeAsync(330);
    const revert = ui.element("changesList").children[0].querySelector('[data-action="discard"]').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(ui.discardCount).toBe(0);
    release();
    await revert;
    await vi.advanceTimersByTimeAsync(500);
    expect(ui.content).toBe(ui.original);
    expect(ui.element("mdInput").value).toBe(ui.original);
    expect(ui.discardCount).toBe(1);
  });

  it("keeps a file unchecked across autosave refreshes in the review drawer", async () => {
    const ui = await startUi();
    ui.edit("# Draft\n");
    await vi.advanceTimersByTimeAsync(330);
    await ui.element("changesPill").click();
    const checkbox = ui.element("changesList").children[0].querySelector('input[type="checkbox"]');
    checkbox.checked = false;
    checkbox.onchange?.();
    ui.edit("# Updated draft\n");
    await vi.advanceTimersByTimeAsync(330);
    // The generated checkbox must not regain the checked attribute.
    const row = ui.element("changesList").children[0];
    expect(row.html).not.toContain('type="checkbox" checked');
  });
});
