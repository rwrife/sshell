/**
 * Shared offline-first desktop UX for the Notes and Explorer demos, served inside
 * the isolated Linux VM (`/app/index.html`) and enhanced with the host-side
 * sandbox review, diff, commit, rollback, and terminal drawers (`/__sshell/*`).
 */
export function buildDemoAppHtml(explorer = false) {
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="theme-color" content="#0f1117" />
<meta name="apple-mobile-web-app-capable" content="yes" />
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
<meta name="apple-mobile-web-app-title" content="SShell Notes" />
<link rel="manifest" href="/manifest.webmanifest" />
<link rel="icon" type="image/svg+xml" href="/icon.svg" />
<link rel="apple-touch-icon" href="/icon-192.png" />
<title>SShell Notes — Sandboxed Note Taker</title>
<style>
  :root {
    --bg: #0f1117;
    --bg-elev: #161922;
    --bg-hover: #1e2330;
    --bg-active: #252c3d;
    --border: #262c3a;
    --text: #e6e9f2;
    --text-muted: #8b93a7;
    --accent: #6c8cff;
    --accent-soft: rgba(108, 140, 255, 0.14);
    --green: #3dd68c;
    --green-soft: rgba(61, 214, 140, 0.14);
    --yellow: #f5b942;
    --yellow-soft: rgba(245, 185, 66, 0.14);
    --red: #ff6b72;
    --red-soft: rgba(255, 107, 114, 0.14);
    --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
  }
  [data-theme="light"] {
    --bg: #f7f8fb;
    --bg-elev: #ffffff;
    --bg-hover: #eef1f7;
    --bg-active: #e3e8f4;
    --border: #dce1ec;
    --text: #191d26;
    --text-muted: #5d667a;
    --accent: #3b63f6;
    --accent-soft: rgba(59, 99, 246, 0.1);
    --green: #169c5b;
    --green-soft: rgba(22, 156, 91, 0.12);
    --yellow: #b77907;
    --yellow-soft: rgba(183, 121, 7, 0.12);
    --red: #d93842;
    --red-soft: rgba(217, 56, 66, 0.12);
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { height: 100%; overflow: hidden; background: var(--bg); color: var(--text); font-family: var(--sans); font-size: 14px; }

  .app { display: flex; flex-direction: column; height: 100%; }

  /* Topbar */
  .topbar {
    height: 46px; display: flex; align-items: center; justify-content: space-between;
    padding: 0 14px; background: var(--bg-elev); border-bottom: 1px solid var(--border);
    user-select: none; gap: 12px; flex-shrink: 0;
  }
  .brand { display: flex; align-items: center; gap: 10px; font-weight: 600; font-size: 14px; letter-spacing: -0.01em; }
  .brand-icon {
    width: 24px; height: 24px; border-radius: 6px; background: linear-gradient(135deg, var(--accent), #9b6cff);
    display: flex; align-items: center; justify-content: center; color: #fff; font-weight: 700; font-size: 13px;
  }
  .pill {
    display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px;
    border-radius: 999px; font-size: 12px; font-weight: 500; border: 1px solid var(--border);
    background: var(--bg); color: var(--text-muted);
  }
  .pill .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--green); }
  .pill.dirty { background: var(--yellow-soft); border-color: var(--yellow); color: var(--yellow); cursor: pointer; }
  .pill.dirty .dot { background: var(--yellow); }
  .pill.clean { cursor: pointer; }
  .pill:hover { filter: brightness(1.08); }

  .top-actions { display: flex; align-items: center; gap: 6px; }
  button {
    font-family: var(--sans); font-size: 12.5px; font-weight: 500;
    color: var(--text); background: var(--bg); border: 1px solid var(--border);
    border-radius: 6px; padding: 5px 10px; cursor: pointer; transition: background 0.12s, border-color 0.12s;
  }
  button:hover { background: var(--bg-hover); }
  button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  button.primary:hover { filter: brightness(1.08); }
  button.danger { color: var(--red); border-color: rgba(255, 107, 114, 0.35); background: var(--red-soft); }
  button.danger:hover { filter: brightness(1.08); }
  button.active { background: var(--accent-soft); border-color: var(--accent); color: var(--accent); }
  button:disabled { opacity: 0.45; cursor: not-allowed; }

  /* Main layout */
  .workspace { flex: 1; display: flex; min-height: 0; position: relative; }

  /* Sidebar */
  .sidebar {
    width: 268px; flex-shrink: 0; background: var(--bg-elev);
    border-right: 1px solid var(--border); display: flex; flex-direction: column; min-height: 0;
  }
  .sidebar-head { padding: 10px; border-bottom: 1px solid var(--border); display: flex; flex-direction: column; gap: 8px; }
  .search-row { display: flex; gap: 6px; }
  .input {
    width: 100%; background: var(--bg); color: var(--text); border: 1px solid var(--border);
    border-radius: 6px; padding: 6px 9px; font-size: 13px; font-family: var(--sans); outline: none;
  }
  .input:focus { border-color: var(--accent); }

  .note-list { flex: 1; overflow-y: auto; padding: 6px; }
  .note-item {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 8px 10px; border-radius: 7px; cursor: pointer; margin-bottom: 2px;
    border: 1px solid transparent;
  }
  .note-item:hover { background: var(--bg-hover); }
  .note-item.selected { background: var(--bg-active); border-color: var(--border); }
  .note-meta { min-width: 0; flex: 1; }
  .note-title { font-weight: 500; font-size: 13.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: flex; align-items: center; gap: 6px; }
  .note-path { font-size: 11.5px; color: var(--text-muted); font-family: var(--mono); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 2px; }
  .badge-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }
  .badge-dot.added { background: var(--green); }
  .badge-dot.modified { background: var(--yellow); }
  .note-actions { display: none; gap: 3px; }
  .note-item:hover .note-actions { display: flex; }
  .icon-btn { padding: 2px 6px; font-size: 11px; border-radius: 4px; }

  .search-hits { border-top: 1px solid var(--border); padding: 8px; max-height: 220px; overflow-y: auto; background: var(--bg); }
  .search-hits h4 { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-muted); margin-bottom: 6px; }
  .hit { padding: 5px 7px; border-radius: 5px; cursor: pointer; font-size: 12px; margin-bottom: 3px; }
  .hit:hover { background: var(--bg-hover); }
  .hit-path { font-family: var(--mono); color: var(--accent); font-size: 11px; }
  .hit-text { color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  .sidebar-foot {
    padding: 8px 10px; border-top: 1px solid var(--border); font-size: 11px; color: var(--text-muted);
    display: flex; align-items: center; justify-content: space-between; gap: 6px;
  }
  .sidebar-foot-path {
    font-family: var(--mono); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1;
  }

  /* Editor Area */
  .editor-pane { flex: 1; display: flex; flex-direction: column; min-width: 0; min-height: 0; }
  .editor-header {
    height: 44px; padding: 0 16px; display: flex; align-items: center; justify-content: space-between;
    border-bottom: 1px solid var(--border); background: var(--bg-elev); gap: 10px; flex-shrink: 0;
  }
  .editor-filename { font-family: var(--mono); font-size: 13px; font-weight: 600; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .editor-status { display: flex; align-items: center; gap: 10px; font-size: 12px; color: var(--text-muted); flex-shrink: 0; }

  .editor-body { flex: 1; display: flex; min-height: 0; }
  .md-input {
    flex: 1; width: 100%; height: 100%; border: none; outline: none; resize: none;
    background: var(--bg); color: var(--text); font-family: var(--mono);
    font-size: 14px; line-height: 1.65; padding: 20px 24px;
  }
  .md-preview {
    flex: 1; overflow-y: auto; padding: 20px 28px; line-height: 1.7;
    border-left: 1px solid var(--border); background: var(--bg-elev);
  }
  .md-preview h1 { font-size: 1.75em; margin: 0.2em 0 0.6em; border-bottom: 1px solid var(--border); padding-bottom: 0.3em; }
  .md-preview h2 { font-size: 1.35em; margin: 1em 0 0.45em; }
  .md-preview h3 { font-size: 1.12em; margin: 0.85em 0 0.35em; }
  .md-preview p { margin: 0.6em 0; }
  .md-preview ul, .md-preview ol { margin: 0.6em 0 0.6em 1.4em; }
  .md-preview li { margin: 0.25em 0; }
  .md-preview code { font-family: var(--mono); font-size: 0.9em; background: var(--bg-hover); padding: 2px 5px; border-radius: 4px; }
  .md-preview pre { background: var(--bg); border: 1px solid var(--border); border-radius: 8px; padding: 12px 14px; overflow-x: auto; margin: 0.8em 0; }
  .md-preview pre code { background: none; padding: 0; }
  .md-preview blockquote { border-left: 3px solid var(--accent); padding: 4px 12px; color: var(--text-muted); margin: 0.7em 0; background: var(--accent-soft); border-radius: 0 6px 6px 0; }
  .md-preview hr { border: none; border-top: 1px solid var(--border); margin: 1.2em 0; }
  .md-preview a { color: var(--accent); }
  .hidden { display: none !important; }
  ${explorer ? `
  .topbar { height: auto; min-height: 46px; padding-top: 6px; padding-bottom: 6px; flex-wrap: wrap; }
  .top-actions { flex-wrap: wrap; }
  .editor-header { height: auto; min-height: 44px; padding-top: 6px; padding-bottom: 6px; flex-wrap: wrap; }
  .editor-filename { width: 100%; }
  .editor-status { flex-wrap: wrap; }
  .md-preview { white-space: pre-wrap; overflow-wrap: anywhere; }
  @media (max-width: 650px) { .sidebar { width: 42%; min-width: 150px; } }
  ` : ""}

  .empty-state {
    flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center;
    gap: 12px; color: var(--text-muted); padding: 32px; text-align: center;
  }
  .empty-state h2 { color: var(--text); font-size: 18px; }
  .empty-state p { max-width: 420px; line-height: 1.55; }

  /* Review & Commit Drawer */
  .drawer {
    position: absolute; top: 0; right: 0; bottom: 0; width: 460px; max-width: 92vw;
    background: var(--bg-elev); border-left: 1px solid var(--border);
    box-shadow: -8px 0 32px rgba(0,0,0,0.35); display: flex; flex-direction: column; z-index: 20;
  }
  .drawer-head {
    padding: 12px 14px; border-bottom: 1px solid var(--border);
    display: flex; align-items: center; justify-content: space-between;
  }
  .drawer-body { flex: 1; overflow-y: auto; padding: 12px 14px; display: flex; flex-direction: column; gap: 12px; }
  .change-row {
    display: flex; align-items: center; gap: 8px; padding: 7px 9px;
    border-radius: 6px; border: 1px solid var(--border); background: var(--bg); cursor: pointer;
  }
  .change-row:hover { background: var(--bg-hover); }
  .tag { font-family: var(--mono); font-size: 11px; font-weight: 700; padding: 1px 6px; border-radius: 4px; }
  .tag.added { background: var(--green-soft); color: var(--green); }
  .tag.modified { background: var(--yellow-soft); color: var(--yellow); }
  .tag.deleted { background: var(--red-soft); color: var(--red); }
  .diff-box {
    font-family: var(--mono); font-size: 12px; line-height: 1.5; background: var(--bg);
    border: 1px solid var(--border); border-radius: 7px; padding: 10px; overflow-x: auto; white-space: pre;
    max-height: 300px; overflow-y: auto;
  }
  .diff-add { color: var(--green); }
  .diff-del { color: var(--red); }
  .diff-hunk { color: var(--accent); }
  .drawer-foot {
    padding: 10px 14px; border-top: 1px solid var(--border); display: flex; justify-content: space-between; gap: 8px;
  }
  .conflict-banner {
    background: var(--red-soft); border: 1px solid var(--red); color: var(--red);
    border-radius: 7px; padding: 9px 11px; font-size: 12px; line-height: 1.45;
  }

  /* Mini Terminal Drawer */
  .term-drawer {
    height: 220px; border-top: 1px solid var(--border); background: var(--bg);
    display: flex; flex-direction: column; flex-shrink: 0;
  }
  .term-head {
    padding: 6px 12px; border-bottom: 1px solid var(--border); background: var(--bg-elev);
    display: flex; align-items: center; justify-content: space-between; font-size: 12px; color: var(--text-muted);
  }
  .term-out {
    flex: 1; overflow-y: auto; padding: 10px 12px; font-family: var(--mono); font-size: 12.5px;
    line-height: 1.45; white-space: pre-wrap; color: var(--text);
  }
  .term-input-row {
    display: flex; align-items: center; gap: 8px; padding: 6px 12px;
    border-top: 1px solid var(--border); background: var(--bg-elev);
  }
  .term-prompt { font-family: var(--mono); color: var(--green); font-size: 12.5px; }
  .term-input {
    flex: 1; border: none; outline: none; background: transparent; color: var(--text);
    font-family: var(--mono); font-size: 12.5px;
  }

  /* Toast */
  .toast {
    position: fixed; bottom: 18px; left: 50%; transform: translateX(-50%);
    background: var(--bg-elev); color: var(--text); border: 1px solid var(--border);
    box-shadow: 0 8px 24px rgba(0,0,0,0.35); border-radius: 8px; padding: 8px 14px;
    font-size: 13px; z-index: 50; transition: opacity 0.2s;
  }

  /* Native In-App Modal */
  .modal-backdrop {
    position: fixed; inset: 0; background: rgba(0, 0, 0, 0.55);
    backdrop-filter: blur(4px); display: flex; align-items: center; justify-content: center;
    z-index: 60; padding: 16px;
  }
  .modal-card {
    width: 100%; max-width: 420px; background: var(--bg-elev);
    border: 1px solid var(--border); border-radius: 12px;
    box-shadow: 0 18px 48px rgba(0,0,0,0.45); padding: 18px; display: flex;
    flex-direction: column; gap: 12px;
  }
  .modal-title { font-weight: 600; font-size: 15px; color: var(--text); }
  .modal-message { font-size: 13px; color: var(--text-muted); line-height: 1.5; white-space: pre-wrap; }
  .modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }
</style>
</head>
<body>
<div class="app">
  <header class="topbar">
    <div class="brand">
      <div class="brand-icon">S</div>
      <span>SShell Notes</span>
      <span id="vmPill" class="pill"><span class="dot"></span><span id="vmInfoText">Booting Linux VM...</span></span>
      <span id="changesPill" class="pill clean" title="Review ephemeral changes & commit to host disk">
        <span class="dot"></span><span id="changesCountText">0 uncommitted</span>
      </span>
      <button id="btnQuickSave" class="primary hidden" title="Commit all changes to host disk (Ctrl/⌘+Shift+S)">Save to Disk</button>
    </div>
    <div class="top-actions">
      <button id="btnInstallApp" class="primary hidden" title="Install as standalone desktop PWA">Install App</button>
      <button id="btnViewEdit" title="Editor only">Edit</button>
      <button id="btnViewSplit" class="active" title="Split editor + preview">Split</button>
      <button id="btnViewPreview" title="Preview only">Preview</button>
      <button id="btnTerm" title="Toggle sandbox Linux shell">Shell</button>
      <button id="btnMcp" title="Connect an external AI agent via MCP">Agent (MCP)</button>
      <button id="btnTheme" title="Switch light/dark theme">Theme</button>
      <button id="btnQuit" class="danger" title="Stop sandbox app">Quit</button>
    </div>
  </header>

  <div class="workspace">
    <aside class="sidebar">
      <div class="sidebar-head">
        <div class="search-row">
          <input id="searchInput" class="input" type="search" placeholder="Search notes (Linux grep)..." />
        </div>
        <button id="btnNewNote" class="primary" style="width:100%">+ New Note (Ctrl/⌘+N)</button>
        ${explorer ? '<button id="btnNewFolder">+ New Folder</button><div style="display:flex;gap:6px;align-items:center;margin-top:8px"><button id="btnUp">Up</button><span id="currentFolder" style="overflow-wrap:anywhere">/work</span></div>' : ""}
      </div>
      <div id="noteList" class="note-list"></div>
      <div id="searchHits" class="search-hits hidden"></div>
      <div class="sidebar-foot">
        <span id="workdirFoot" class="sidebar-foot-path" title="Host directory mounted read-only under CoW">/work</span>
        <button id="btnOpenFolder" class="icon-btn" title="Open another host folder">Open Folder…</button>
      </div>
    </aside>

    <main class="editor-pane">
      <div id="emptyState" class="empty-state">
        <h2>Sandboxed Note Taker</h2>
        <p>Every note you write lives inside an isolated Linux WebAssembly VM with a Copy-on-Write filesystem. Your host disk stays untouched until you review the diff and click <strong>Commit</strong>.</p>
        <div style="display:flex; gap:8px; margin-top:6px;">
          <button id="btnCreateWelcome" class="primary">Create Welcome Note</button>
          <button id="btnNewFromEmpty">New Blank Note</button>
        </div>
      </div>

      <div id="editorContainer" class="hidden" style="display:flex; flex-direction:column; flex:1; min-height:0;">
        <div class="editor-header">
          <span id="activeFileName" class="editor-filename"></span>
          <div class="editor-status">
            <span id="wordCount">0 words</span>
            <span id="saveState">Saved in VM</span>
            <button id="btnRevertNote" class="hidden">Revert Note</button>
            <button id="btnRenameNote">Rename</button>
            ${explorer ? '<button id="btnMoveEntry">Move</button>' : ""}
            <button id="btnDeleteNote" class="danger">Delete</button>
          </div>
        </div>
        <div class="editor-body">
          <textarea id="mdInput" class="md-input" spellcheck="true" placeholder="Write Markdown notes here..."></textarea>
          <div id="mdPreview" class="md-preview"></div>
        </div>
      </div>

      <div id="termDrawer" class="term-drawer hidden">
        <div class="term-head">
          <span>Sandbox Linux Shell (/work — ephemeral CoW)</span>
          <button id="btnCloseTerm" class="icon-btn">Close</button>
        </div>
        <div id="termOut" class="term-out">Type a Linux command below (e.g. uname -a, ls -la, wc -l *.md)...</div>
        <form id="termForm" class="term-input-row">
          <span class="term-prompt">user@unkernel:/work$</span>
          <input id="termInput" class="term-input" autocomplete="off" placeholder="Enter command..." />
        </form>
      </div>
    </main>

    <aside id="changesDrawer" class="drawer hidden">
      <div class="drawer-head">
        <strong>Ephemeral CoW Changes</strong>
        <button id="btnCloseDrawer" class="icon-btn">Close</button>
      </div>
      <div class="drawer-body">
        <div id="drawerHostInfo" style="font-size:12px; color:var(--text-muted); font-family:var(--mono);"></div>
        <div id="conflictBanner" class="conflict-banner hidden"></div>
        <div id="changesList" style="display:flex; flex-direction:column; gap:6px;"></div>
        <div id="diffContainer" class="hidden">
          <div style="font-size:11.5px; color:var(--text-muted); margin-bottom:4px;">Unified Diff</div>
          <div id="diffBox" class="diff-box"></div>
        </div>
      </div>
      <div class="drawer-foot">
        <button id="btnDiscardAll" class="danger">Discard All</button>
        <button id="btnCommitSelected" class="primary">Commit Selected to Disk</button>
      </div>
    </aside>
  </div>
</div>

<div id="toast" class="toast hidden"></div>

<div id="mcpBackdrop" class="modal-backdrop hidden" role="dialog" aria-modal="true">
  <div class="modal-card" style="max-width:560px;">
    <div style="display:flex;align-items:center;justify-content:space-between;">
      <div class="modal-title">Connect External AI Agent (Local MCP)</div>
      <button type="button" id="mcpClose" class="icon-btn">Close</button>
    </div>
    <div class="modal-message">External agents (Claude Desktop, Cursor, Antigravity, Codex) can send commands, read/write notes in VM memory, inspect diffs, and request commits on this live sandbox.</div>
    <div>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;font-size:12px;color:var(--text-muted);">
        <span>Stdio MCP Config (works with any MCP client)</span>
        <button type="button" id="btnCopyStdioMcp" class="icon-btn">Copy JSON</button>
      </div>
      <pre id="mcpStdioPre" class="diff-box" style="max-height:140px;"></pre>
    </div>
    <div>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;font-size:12px;color:var(--text-muted);">
        <span>Streamable HTTP MCP Endpoint (direct to this live VM)</span>
        <button type="button" id="btnCopyHttpMcp" class="icon-btn">Copy JSON</button>
      </div>
      <pre id="mcpHttpPre" class="diff-box" style="max-height:150px;"></pre>
    </div>
  </div>
</div>

<div id="modalBackdrop" class="modal-backdrop hidden" role="dialog" aria-modal="true">
  <form id="modalForm" class="modal-card">
    <div id="modalTitle" class="modal-title"></div>
    <div id="modalMessage" class="modal-message hidden"></div>
    <input id="modalInput" class="input hidden" type="text" autocomplete="off" />
    <div class="modal-actions">
      <button type="button" id="modalCancel">Cancel</button>
      <button type="submit" id="modalConfirm" class="primary">OK</button>
    </div>
  </form>
</div>

<script>
(() => {
  const state = {
    notes: [],
    activePath: null,
    content: "",
    view: "split",
    changes: [],
    conflicts: [],
    selectedCommitPaths: new Set(),
    previousChangePaths: new Set(),
    activeDiffPath: null,
    saveTimer: null,
    searchTimer: null,
    workdir: "/work",
    directory: "",
    editable: true,
    imageUrl: null,
    dirty: false,
    saving: Promise.resolve(),
    revision: 0,
    reverting: false,
  };
  const explorer = ${explorer};

  const $ = (id) => document.getElementById(id);

  function showToast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.add("hidden"), 2600);
  }
  window.addEventListener("unhandledrejection", (event) => {
    showToast(event.reason?.message || "Operation failed");
  });

  function showModal({ title, message, inputValue, confirmText = "OK", danger = false }) {
    return new Promise((resolve) => {
      const backdrop = $("modalBackdrop");
      const form = $("modalForm");
      const input = $("modalInput");
      const msgEl = $("modalMessage");
      const okBtn = $("modalConfirm");
      const cancelBtn = $("modalCancel");

      $("modalTitle").textContent = title;
      if (message) {
        msgEl.textContent = message;
        msgEl.classList.remove("hidden");
      } else {
        msgEl.classList.add("hidden");
      }

      const isPrompt = inputValue !== undefined;
      if (isPrompt) {
        input.value = inputValue;
        input.classList.remove("hidden");
      } else {
        input.classList.add("hidden");
      }

      okBtn.textContent = confirmText;
      okBtn.className = danger ? "danger" : "primary";
      backdrop.classList.remove("hidden");

      const finish = (val) => {
        backdrop.classList.add("hidden");
        form.onsubmit = null;
        cancelBtn.onclick = null;
        backdrop.onclick = null;
        window.removeEventListener("keydown", onEsc, true);
        resolve(val);
      };

      const onEsc = (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          finish(isPrompt ? null : false);
        }
      };

      window.addEventListener("keydown", onEsc, true);
      cancelBtn.onclick = () => finish(isPrompt ? null : false);
      backdrop.onclick = (e) => {
        if (e.target === backdrop) finish(isPrompt ? null : false);
      };
      form.onsubmit = (e) => {
        e.preventDefault();
        finish(isPrompt ? input.value : true);
      };

      setTimeout(() => {
        if (isPrompt) {
          input.focus();
          input.select();
        } else {
          okBtn.focus();
        }
      }, 10);
    });
  }

  function escapeHtml(str) {
    return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function renderMarkdown(md) {
    const lines = md.replace(/\\r\\n/g, "\\n").split("\\n");
    let html = "";
    let inCode = false;
    let inList = false;

    const inline = (s) => {
      let out = escapeHtml(s);
      out = out.replace(/\`([^\`]+)\`/g, "<code>$1</code>");
      out = out.replace(/\\*\\*([^*]+)\\*\\*/g, "<strong>$1</strong>");
      out = out.replace(/\\*([^*]+)\\*/g, "<em>$1</em>");
      out = out.replace(/\\[([^\\]]+)\\]\\((https?:\\/\\/[^)]+)\\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
      return out;
    };

    for (const line of lines) {
      if (line.startsWith("\`\`\`")) {
        if (inList) { html += "</ul>"; inList = false; }
        if (!inCode) { inCode = true; html += "<pre><code>"; }
        else { inCode = false; html += "</code></pre>"; }
        continue;
      }
      if (inCode) {
        html += escapeHtml(line) + "\\n";
        continue;
      }
      if (/^\\s*[-*+]\\s+\\[( |x|X)\\]\\s+/.test(line)) {
        if (!inList) { html += "<ul>"; inList = true; }
        const checked = /^\\s*[-*+]\\s+\\[(x|X)\\]/.test(line);
        const text = line.replace(/^\\s*[-*+]\\s+\\[( |x|X)\\]\\s+/, "");
        html += '<li style="list-style:none;margin-left:-1.1em;">' + (checked ? "☑ " : "☐ ") + inline(text) + "</li>";
        continue;
      }
      if (/^\\s*[-*+]\\s+/.test(line)) {
        if (!inList) { html += "<ul>"; inList = true; }
        html += "<li>" + inline(line.replace(/^\\s*[-*+]\\s+/, "")) + "</li>";
        continue;
      }
      if (inList) { html += "</ul>"; inList = false; }

      if (/^---+$/.test(line.trim())) { html += "<hr />"; continue; }
      if (line.startsWith("### ")) { html += "<h3>" + inline(line.slice(4)) + "</h3>"; continue; }
      if (line.startsWith("## ")) { html += "<h2>" + inline(line.slice(3)) + "</h2>"; continue; }
      if (line.startsWith("# ")) { html += "<h1>" + inline(line.slice(2)) + "</h1>"; continue; }
      if (line.startsWith("> ")) { html += "<blockquote>" + inline(line.slice(2)) + "</blockquote>"; continue; }
      if (line.trim() === "") { continue; }
      html += "<p>" + inline(line) + "</p>";
    }
    if (inList) html += "</ul>";
    if (inCode) html += "</code></pre>";
    return html || '<p style="color:var(--text-muted)">Empty note</p>';
  }

  function updatePreviewAndStats() {
    if (explorer) $("mdPreview").textContent = $("mdInput").value;
    else $("mdPreview").innerHTML = renderMarkdown($("mdInput").value);
    const words = $("mdInput").value.trim().split(/\\s+/).filter(Boolean).length;
    $("wordCount").textContent = words + (words === 1 ? " word" : " words");
  }

  function setView(mode) {
    state.view = mode;
    $("btnViewEdit").classList.toggle("active", mode === "edit");
    $("btnViewSplit").classList.toggle("active", mode === "split");
    $("btnViewPreview").classList.toggle("active", mode === "preview");
    $("mdInput").classList.toggle("hidden", mode === "preview");
    $("mdPreview").classList.toggle("hidden", mode === "edit");
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, opts);
    return res;
  }

  async function loadVmInfo() {
    try {
      const [vmRes, statusRes] = await Promise.all([
        api("/api/info"),
        api("/__sshell/status"),
      ]);
      const vm = await vmRes.json();
      const st = await statusRes.json();
      state.workdir = st.workdir || "/work";
      const netLabel = st.netMode === "full" ? "Internet" : st.netMode === "local" ? "Host Only" : "Offline";
      $("vmInfoText").textContent = vm.kernel + " · " + netLabel;
      $("workdirFoot").textContent = state.workdir;
      $("workdirFoot").title = "Host workdir (CoW protected): " + state.workdir;
    } catch {
      $("vmInfoText").textContent = "Linux VM Connected";
    }
  }

  async function loadNotes() {
    const res = await api(explorer ? "/api/files?path=" + encodeURIComponent(state.directory) : "/api/notes");
    if (explorer && res.status === 404 && state.directory) {
      state.directory = state.directory.split("/").slice(0, -1).join("/");
      await loadNotes();
      showToast("The previous folder no longer exists. Showing its nearest available parent.");
      return;
    }
    if (!res.ok) {
      const error = await res.json();
      throw new Error(error.error || "Could not list files");
    }
    state.notes = await res.json();
    if (explorer) {
      state.notes.sort((a, b) => (b.kind === "dir") - (a.kind === "dir") || a.name.localeCompare(b.name));
      $("currentFolder").textContent = "/work" + (state.directory ? "/" + state.directory : "");
      $("btnUp").disabled = !state.directory;
    }
    renderNoteList();
  }

  async function loadChanges() {
    const res = await api("/__sshell/changes");
    if (!res.ok) throw new Error("Could not load uncommitted changes");
    const data = await res.json();
    state.changes = data.changes || [];
    state.conflicts = data.conflicts || [];
    const existingPaths = new Set(state.changes.map((c) => c.path));
    for (const p of [...state.selectedCommitPaths]) {
      if (!existingPaths.has(p)) state.selectedCommitPaths.delete(p);
    }
    for (const c of state.changes) {
      if (!state.previousChangePaths.has(c.path) && !state.selectedCommitPaths.has(c.path)) {
        state.selectedCommitPaths.add(c.path);
      }
    }
    state.previousChangePaths = existingPaths;
    const count = state.changes.length;
    const pill = $("changesPill");
    pill.classList.toggle("dirty", count > 0);
    pill.classList.toggle("clean", count === 0);
    $("changesCountText").textContent = count === 0 ? "0 uncommitted" : count + " uncommitted";
    $("btnQuickSave").classList.toggle("hidden", count === 0);

    const activeChange = state.changes.find((c) => c.path === state.activePath);
    $("btnRevertNote").classList.toggle("hidden", !activeChange);

    renderNoteList();
    if (!$("changesDrawer").classList.contains("hidden")) {
      renderChangesDrawer(data.stats);
    }
  }

  function renderNoteList() {
    const list = $("noteList");
    const changeMap = new Map(state.changes.map((c) => [c.path, c.kind]));
    if (state.notes.length === 0) {
      list.innerHTML = '<div style="padding:16px 10px;color:var(--text-muted);font-size:12.5px;">' + (explorer ? "This folder is empty." : "No notes yet. Click + New Note to create one in the VM.") + '</div>';
      return;
    }
    list.innerHTML = "";
    for (const note of state.notes) {
      const el = document.createElement("div");
      el.className = "note-item" + (note.path === state.activePath ? " selected" : "");
      if (explorer) {
        el.setAttribute("role", "button");
        el.setAttribute("aria-label", (note.kind === "dir" ? "Folder " : "File ") + note.name);
        el.tabIndex = 0;
        el.onkeydown = (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            if (note.kind === "dir") navigateDirectory(note.path);
            else openNote(note.path);
          }
        };
      }
      const changeKind = changeMap.get(note.path);
      const dot = changeKind ? '<span class="badge-dot ' + changeKind + '" title="' + changeKind + ' in VM memory"></span>' : "";
      el.innerHTML =
        '<div class="note-meta">' +
          '<div class="note-title">' + dot + '<span>' + (explorer && note.kind === "dir" ? "[Folder] " : "") + escapeHtml(note.title || note.name) + '</span></div>' +
          '<div class="note-path">' + escapeHtml(note.path) + '</div>' +
        '</div>';
      el.onclick = () => openNote(note.path);
      if (explorer && note.kind === "dir") {
        el.title = "Click to select; double-click to open";
        el.ondblclick = () => navigateDirectory(note.path);
      }
      list.appendChild(el);
    }
  }

  function clearSaveTimer() {
    clearTimeout(state.saveTimer);
    state.saveTimer = null;
  }

  async function flushSave() {
    clearSaveTimer();
    await state.saving;
    if (state.dirty) await saveActiveNote();
  }

  async function navigateDirectory(dir) {
    if (state.reverting) return;
    await flushSave();
    state.directory = dir;
    state.activePath = null;
    state.dirty = false;
    $("editorContainer").classList.add("hidden");
    $("emptyState").classList.remove("hidden");
    $("searchInput").value = "";
    await loadNotes();
  }

  async function openNote(relPath, flush = true) {
    if (flush && state.reverting) return;
    if (flush) await flushSave();
    const entry = state.notes.find((n) => n.path === relPath);
    const directory = explorer && entry?.kind === "dir";
    const unsupported = explorer && entry && !["dir", "file"].includes(entry.kind);
    const res = directory || unsupported ? null : await api((explorer ? "/api/file?path=" : "/api/note?path=") + encodeURIComponent(relPath));
    if (res && !res.ok && !explorer) {
      showToast("Could not open " + relPath);
      return;
    }
    if (state.imageUrl) URL.revokeObjectURL(state.imageUrl);
    state.imageUrl = null;
    state.editable = !directory && !unsupported && !!res?.ok;
    const image = res?.ok && res.headers.get("content-type")?.startsWith("image/");
    if (image) state.editable = false;
    let text = "";
    let message = directory ? "Folder selected. Double-click it in the sidebar to open it. Rename, move and delete also work on folders." : "No preview available for this entry (symlinks are not followed).";
    if (res?.ok && !explorer) {
      text = await res.text();
    } else if (res?.ok && !image) {
      const bytes = await res.arrayBuffer();
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        if (text.includes("\\0")) throw new Error("Binary data");
      } catch {
        state.editable = false;
        message = "This file contains binary or non-UTF-8 data. No text preview is available.";
      }
    } else if (res && !res.ok) {
      const error = await res.json();
      message = error.error || "Could not open file";
      state.editable = false;
    }
    state.activePath = relPath;
    state.content = text;
    state.dirty = false;
    state.revision++;
    $("emptyState").classList.add("hidden");
    $("editorContainer").classList.remove("hidden");
    $("activeFileName").textContent = relPath;
    $("mdInput").value = text;
    $("saveState").textContent = "Saved in VM";
    updatePreviewAndStats();
    if (explorer) {
      for (const id of ["btnViewEdit", "btnViewSplit", "btnViewPreview"]) $(id).classList.add("hidden");
      $("mdInput").classList.toggle("hidden", !state.editable);
      $("mdPreview").classList.toggle("hidden", state.editable);
      if (!state.editable) {
        $("mdPreview").textContent = message;
        if (image) {
          state.imageUrl = URL.createObjectURL(await res.blob());
          const img = document.createElement("img");
          img.src = state.imageUrl;
          img.alt = relPath;
          img.style.cssText = "max-width:100%;max-height:100%;object-fit:contain";
          img.onerror = () => { $("mdPreview").textContent = "Could not decode this image."; };
          $("mdPreview").replaceChildren(img);
        }
      }
      $("wordCount").classList.toggle("hidden", !state.editable);
      $("saveState").classList.toggle("hidden", !state.editable);
    }
    renderNoteList();
    const activeChange = state.changes.find((c) => c.path === state.activePath);
    $("btnRevertNote").classList.toggle("hidden", !activeChange);
  }

  async function saveActiveNote() {
    clearSaveTimer();
    if (!state.activePath || !state.editable || !state.dirty) return;
    const path = state.activePath;
    const text = $("mdInput").value;
    const revision = state.revision;
    $("saveState").textContent = "Saving...";
    const save = state.saving.then(async () => {
      const res = await api((explorer ? "/api/file?path=" : "/api/note?path=") + encodeURIComponent(path), {
        method: "PUT",
        body: text,
      });
      if (res.ok) {
        if (state.activePath === path && state.revision === revision) {
          state.content = text;
          state.dirty = false;
          $("saveState").textContent = "Saved in VM (ephemeral)";
        }
        await Promise.all([loadNotes(), loadChanges()]);
      } else {
        $("saveState").textContent = "Save failed";
        const error = await res.json();
        throw new Error(error.error || "Save failed");
      }
    });
    state.saving = save.catch((error) => { showToast(error.message || "Save failed"); });
    await save;
  }

  async function createNote(defaultName, initialText) {
    if (state.reverting) return;
    let name = defaultName;
    if (!name) {
      name = await showModal({
        title: explorer ? "New Text File" : "New Note",
        message: explorer ? "Enter a relative filename in the current folder (e.g. readme.txt):" : "Enter a filename (subfolders like ideas/plan.md are supported):",
        inputValue: explorer ? "untitled.txt" : "note-" + new Date().toISOString().slice(0, 10) + ".md",
        confirmText: "Create",
      });
      if (!name) return;
    }
    name = name.trim().replace(/^\\/+/, "");
    if (!explorer && !/\\.md$/i.test(name)) name += ".md";
    if (explorer) name = (state.directory ? state.directory + "/" : "") + name;
    if (state.notes.some((n) => n.path === name)) { showToast("That filename already exists"); return; }
    const body = initialText ?? (explorer ? "" : "# " + name.replace(/\\.md$/i, "").split("/").pop() + "\\n\\n");
    const res = await api((explorer ? "/api/file?create=1&path=" : "/api/note?path=") + encodeURIComponent(name), {
      method: "PUT",
      body,
    });
    if (!res.ok) {
      const error = await res.json();
      showToast(error.error || "Failed to create file");
      return;
    }
    await Promise.all([loadNotes(), loadChanges()]);
    await openNote(name);
    $("mdInput").focus();
  }

  async function renameActiveNote(move = false) {
    if (state.reverting) return;
    await flushSave();
    if (!state.activePath) return;
    const next = await showModal({
      title: move ? "Move Entry" : explorer ? "Rename Entry" : "Rename Note",
      message: explorer ? "Enter the destination path relative to /work. The parent folder must exist." : undefined,
      inputValue: state.activePath,
      confirmText: move ? "Move" : "Rename",
    });
    if (!next || next.trim() === state.activePath) return;
    let clean = next.trim().replace(/^\\/+/, "");
    if (!explorer && !/\\.md$/i.test(clean)) clean += ".md";
    const res = await api((explorer ? "/api/move?from=" : "/api/rename?from=") + encodeURIComponent(state.activePath) + "&to=" + encodeURIComponent(clean), {
      method: "POST",
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast(err.error || "Rename failed");
      return;
    }
    state.activePath = clean;
    if (explorer) state.directory = clean.split("/").slice(0, -1).join("/");
    $("activeFileName").textContent = clean;
    await Promise.all([loadNotes(), loadChanges()]);
    await openNote(clean, false);
    showToast("Renamed to " + clean);
  }

  async function deleteActiveNote() {
    if (state.reverting) return;
    await flushSave();
    if (!state.activePath) return;
    const ok = await showModal({
      title: explorer ? "Delete Entry" : "Delete Note",
      message: "Delete " + state.activePath + (explorer ? " and all contents (if a folder)" : "") + " inside the sandbox VM?\\n(Your host disk stays untouched until committed.)",
      confirmText: "Delete",
      danger: true,
    });
    if (!ok) return;
    const target = state.activePath;
    const res = await api((explorer ? "/api/file?path=" : "/api/note?path=") + encodeURIComponent(target), { method: "DELETE" });
    if (!res.ok) {
      showToast("Delete failed");
      return;
    }
    state.activePath = null;
    $("editorContainer").classList.add("hidden");
    $("emptyState").classList.remove("hidden");
    await Promise.all([loadNotes(), loadChanges()]);
    showToast("Deleted " + target + " (in VM)");
  }

  function renderDiffHtml(diffText) {
    if (!diffText) return '<span style="color:var(--text-muted)">No text diff available.</span>';
    return diffText.split("\\n").map((line) => {
      const esc = escapeHtml(line);
      if (line.startsWith("+") && !line.startsWith("+++")) return '<span class="diff-add">' + esc + "</span>";
      if (line.startsWith("-") && !line.startsWith("---")) return '<span class="diff-del">' + esc + "</span>";
      if (line.startsWith("@@")) return '<span class="diff-hunk">' + esc + "</span>";
      return esc;
    }).join("\\n");
  }

  async function showDiffFor(relPath) {
    state.activeDiffPath = relPath;
    const url = relPath ? "/__sshell/diff?path=" + encodeURIComponent(relPath) : "/__sshell/diff";
    const res = await api(url);
    const data = await res.json();
    $("diffContainer").classList.remove("hidden");
    $("diffBox").innerHTML = renderDiffHtml(data.diff);
  }

  function renderChangesDrawer(stats) {
    const kb = stats ? (stats.upperBytes / 1024).toFixed(1) + " KiB in VM RAM" : "";
    $("drawerHostInfo").textContent = "Host dir: " + state.workdir + (kb ? " · " + kb : "");

    const cb = $("conflictBanner");
    if (state.conflicts.length > 0) {
      cb.classList.remove("hidden");
      cb.innerHTML = "<strong>External host changes detected:</strong><br/>" +
        state.conflicts.map((c) => escapeHtml(c.path + " — " + c.reason)).join("<br/>");
    } else {
      cb.classList.add("hidden");
    }

    const list = $("changesList");
    list.innerHTML = "";
    if (state.changes.length === 0) {
      list.innerHTML = '<div style="color:var(--text-muted);font-size:13px;">No uncommitted changes. Everything matches host disk.</div>';
      $("diffContainer").classList.add("hidden");
      $("btnCommitSelected").disabled = true;
      $("btnDiscardAll").disabled = true;
      return;
    }
    $("btnCommitSelected").disabled = false;
    $("btnDiscardAll").disabled = false;

    for (const c of state.changes) {
      const row = document.createElement("div");
      row.className = "change-row";
      const checked = state.selectedCommitPaths.has(c.path) ? "checked" : "";
      row.innerHTML =
        '<input type="checkbox" ' + checked + ' />' +
        '<span class="tag ' + c.kind + '">' + (c.kind === "added" ? "+" : c.kind === "modified" ? "~" : "-") + '</span>' +
        '<span style="flex:1;font-family:var(--mono);font-size:12.5px;overflow:hidden;text-overflow:ellipsis;">' + escapeHtml(c.path) + '</span>' +
        '<button class="icon-btn" data-action="diff">Diff</button>' +
        '<button class="icon-btn danger" data-action="discard">Revert</button>';
      const box = row.querySelector('input[type="checkbox"]');
      box.onchange = () => {
        if (box.checked) state.selectedCommitPaths.add(c.path);
        else state.selectedCommitPaths.delete(c.path);
      };
      row.querySelector('[data-action="diff"]').onclick = (e) => { e.stopPropagation(); showDiffFor(c.path); };
      row.querySelector('[data-action="discard"]').onclick = async (e) => {
        e.stopPropagation();
        await discardChanges(c.path);
      };
      row.onclick = (e) => {
        if (e.target.tagName !== "INPUT" && e.target.tagName !== "BUTTON") showDiffFor(c.path);
      };
      list.appendChild(row);
    }

    showDiffFor(state.activeDiffPath && state.changes.some((c) => c.path === state.activeDiffPath) ? state.activeDiffPath : state.changes[0].path);
  }

  async function refreshAfterHostSync(toastMsg) {
    await Promise.all([loadNotes(), loadChanges()]);
    if (state.activePath) {
      const stillExists = state.notes.some((n) => n.path === state.activePath);
      if (stillExists) await openNote(state.activePath, false);
      else {
        state.activePath = null;
        $("editorContainer").classList.add("hidden");
        $("emptyState").classList.remove("hidden");
      }
    }
    showToast(toastMsg);
  }

  async function discardChanges(path) {
    if (state.reverting) return;
    state.reverting = true;
    $("mdInput").disabled = true;
    try {
      clearSaveTimer();
      await state.saving;
      const res = await api("/__sshell/discard", { method: "POST", body: JSON.stringify(path ? { path } : {}) });
      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.error || error.message || "Revert failed");
      }
      const affectsActive = !path || state.activePath === path || state.activePath?.startsWith(path + "/");
      if (affectsActive) {
        state.dirty = false;
        state.revision++;
        if (explorer && !path) state.directory = "";
        await refreshAfterHostSync(path ? "Reverted " + path : "Discarded all uncommitted changes");
      } else {
        await Promise.all([loadNotes(), loadChanges()]);
        if (state.dirty) state.saveTimer = setTimeout(saveActiveNote, 320);
        showToast("Reverted " + path);
      }
    } finally {
      state.reverting = false;
      $("mdInput").disabled = false;
    }
  }

  // Event wiring
  $("btnViewEdit").onclick = () => setView("edit");
  $("btnViewSplit").onclick = () => setView("split");
  $("btnViewPreview").onclick = () => setView("preview");

  $("btnTheme").onclick = () => {
    const cur = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", cur);
  };

  $("btnNewNote").onclick = () => createNote();
  $("btnNewFromEmpty").onclick = () => createNote();
  $("btnCreateWelcome").onclick = () => createNote(
    "welcome.md",
    "# Welcome to SShell Notes\\n\\nThis app is running **inside an isolated Linux WebAssembly VM** (\`unkernel\`).\\n\\n- [x] Zero Docker or daemon required\\n- [x] Offline by default\\n- [x] Copy-on-Write filesystem protects your host disk\\n- [ ] Click **uncommitted** in the top bar to inspect diffs & commit to disk\\n\\nTry opening the **Shell** button above and running \`uname -a\` or \`ls -la\`!\\n"
  );

  $("btnRenameNote").onclick = () => renameActiveNote();
  if (explorer) {
    $("btnMoveEntry").onclick = () => renameActiveNote(true);
    $("btnUp").onclick = () => navigateDirectory(state.directory.split("/").slice(0, -1).join("/"));
    $("btnNewFolder").onclick = async () => {
      const name = await showModal({ title: "New Folder", inputValue: "New Folder", confirmText: "Create" });
      if (!name) return;
      const path = (state.directory ? state.directory + "/" : "") + name;
      const res = await api("/api/directory?path=" + encodeURIComponent(path), { method: "POST" });
      if (!res.ok) { showToast((await res.json()).error || "Could not create folder"); return; }
      await Promise.all([loadNotes(), loadChanges()]);
    };
  }
  $("btnDeleteNote").onclick = () => deleteActiveNote();
  $("btnRevertNote").onclick = async () => {
    if (!state.activePath) return;
    await discardChanges(state.activePath);
  };

  $("mdInput").addEventListener("input", () => {
    if (state.reverting || !state.editable) return;
    updatePreviewAndStats();
    state.dirty = true;
    state.revision++;
    $("saveState").textContent = "Editing...";
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(saveActiveNote, 320);
  });

  $("mdInput").addEventListener("keydown", (e) => {
    if (e.key === "Tab") {
      e.preventDefault();
      const el = $("mdInput");
      const start = el.selectionStart;
      el.value = el.value.slice(0, start) + "  " + el.value.slice(el.selectionEnd);
      el.selectionStart = el.selectionEnd = start + 2;
      el.dispatchEvent(new Event("input"));
    }
  });

  window.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "s") {
      e.preventDefault();
      quickCommitAll();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      flushSave().then(() => showToast("Saved in VM memory"));
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "n") {
      e.preventDefault();
      createNote();
    }
  });

  async function quickCommitAll() {
    await flushSave();
    if (state.changes.length === 0) {
      showToast("All notes are already saved to host disk");
      return;
    }
    const res = await api("/__sshell/commit", {
      method: "POST",
      body: JSON.stringify({}),
    });
    if (res.status === 409) {
      const data = await res.json();
      const forceOk = await showModal({
        title: "Host File Conflict",
        message: "External host file changes detected:\\n" + data.message + "\\n\\nForce overwrite host disk?",
        confirmText: "Force Commit",
        danger: true,
      });
      if (forceOk) {
        const retry = await api("/__sshell/commit", {
          method: "POST",
          body: JSON.stringify({ force: true }),
        });
        if (retry.ok) await refreshAfterHostSync("Saved all notes to host disk");
      }
      return;
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast("Save blocked: " + (err.message || err.error || res.status));
      return;
    }
    const data = await res.json();
    await refreshAfterHostSync("Saved " + data.result.applied + " change(s) to host disk");
  }

  $("btnQuickSave").onclick = () => quickCommitAll();

  $("btnOpenFolder").onclick = async () => {
    await flushSave();
    let force = false;
    if (state.changes.length > 0) {
      const ok = await showModal({
        title: "Uncommitted Changes",
        message: "You have " + state.changes.length + " uncommitted change(s). Switching folders will discard them unless you save to disk first.\\n\\nDiscard and switch folder?",
        confirmText: "Discard & Switch",
        danger: true,
      });
      if (!ok) return;
      force = true;
    }
    const res = await api("/__sshell/pick-folder", {
      method: "POST",
      body: JSON.stringify({ force }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast(data.message || data.error || "Could not open folder picker");
      return;
    }
    if (data.cancelled) return;
    state.workdir = data.workdir;
    state.activePath = null;
    state.directory = "";
    state.dirty = false;
    $("workdirFoot").textContent = state.workdir;
    $("workdirFoot").title = "Host workdir (CoW protected): " + state.workdir;
    $("editorContainer").classList.add("hidden");
    $("emptyState").classList.remove("hidden");
    await Promise.all([loadNotes(), loadChanges()]);
    if (state.notes.length > 0) {
      await openNote(state.notes[0].path);
    }
    showToast("Opened folder: " + state.workdir);
  };

  $("searchInput").addEventListener("input", () => {
    clearTimeout(state.searchTimer);
    const q = $("searchInput").value.trim();
    if (explorer) {
      renderNoteList();
      for (const el of $("noteList").children) {
        el.classList.toggle("hidden", !el.textContent.toLowerCase().includes(q.toLowerCase()));
      }
      return;
    }
    if (!q) {
      $("searchHits").classList.add("hidden");
      return;
    }
    state.searchTimer = setTimeout(async () => {
      const res = await api("/api/search?q=" + encodeURIComponent(q));
      const hits = await res.json();
      const box = $("searchHits");
      box.classList.remove("hidden");
      if (hits.length === 0) {
        box.innerHTML = '<h4>Search Results</h4><div style="color:var(--text-muted);font-size:12px;">No matches found.</div>';
        return;
      }
      box.innerHTML = "<h4>Search Results (" + hits.length + ")</h4>";
      for (const h of hits) {
        const el = document.createElement("div");
        el.className = "hit";
        el.innerHTML = '<div class="hit-path">' + escapeHtml(h.path) + ":" + h.line + '</div><div class="hit-text">' + escapeHtml(h.text) + "</div>";
        el.onclick = () => openNote(h.path);
        box.appendChild(el);
      }
    }, 200);
  });

  // Changes Drawer
  $("changesPill").onclick = async () => {
    $("changesDrawer").classList.toggle("hidden");
    if (!$("changesDrawer").classList.contains("hidden")) {
      await loadChanges();
    }
  };
  $("btnCloseDrawer").onclick = () => $("changesDrawer").classList.add("hidden");

  $("btnDiscardAll").onclick = async () => {
    const ok = await showModal({
      title: "Discard All Changes",
      message: "Discard ALL uncommitted changes and restore host disk state?",
      confirmText: "Discard All",
      danger: true,
    });
    if (!ok) return;
    await discardChanges();
  };

  $("btnCommitSelected").onclick = async () => {
    await flushSave();
    const paths = [...state.selectedCommitPaths];
    if (paths.length === 0) {
      showToast("Select at least one file to commit");
      return;
    }
    const res = await api("/__sshell/commit", {
      method: "POST",
      body: JSON.stringify({ paths }),
    });
    if (res.status === 409) {
      const data = await res.json();
      const forceOk = await showModal({
        title: "Host File Conflict",
        message: "External host file changes detected:\\n" + data.message + "\\n\\nForce overwrite host disk?",
        confirmText: "Force Commit",
        danger: true,
      });
      if (forceOk) {
        const retry = await api("/__sshell/commit", {
          method: "POST",
          body: JSON.stringify({ paths, force: true }),
        });
        if (retry.ok) await refreshAfterHostSync("Committed " + paths.length + " change(s) to host disk");
      }
      return;
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast("Commit blocked: " + (err.message || err.error || res.status));
      return;
    }
    const data = await res.json();
    await refreshAfterHostSync("Committed " + data.result.applied + " change(s) to host disk");
  };

  // Mini Linux Terminal Drawer
  $("btnTerm").onclick = () => {
    $("termDrawer").classList.toggle("hidden");
    $("btnTerm").classList.toggle("active", !$("termDrawer").classList.contains("hidden"));
    if (!$("termDrawer").classList.contains("hidden")) $("termInput").focus();
  };
  $("btnCloseTerm").onclick = () => {
    $("termDrawer").classList.add("hidden");
    $("btnTerm").classList.remove("active");
  };
  $("termForm").onsubmit = async (e) => {
    e.preventDefault();
    const cmd = $("termInput").value.trim();
    if (!cmd) return;
    $("termInput").value = "";
    const out = $("termOut");
    out.textContent += "\\n$ " + cmd + "\\n";
    const res = await api("/__sshell/exec", {
      method: "POST",
      body: JSON.stringify({ shell: cmd }),
    });
    const data = await res.json();
    if (data.stdout) out.textContent += data.stdout;
    if (data.stderr) out.textContent += data.stderr;
    if (data.exitCode !== 0) out.textContent += "[exit " + data.exitCode + "]\\n";
    out.scrollTop = out.scrollHeight;
    await Promise.all([loadNotes(), loadChanges()]);
  };

  // Connect AI Agent (MCP) Modal
  let cachedMcpConfig = null;
  $("btnMcp").onclick = async () => {
    const res = await api("/__sshell/mcp-config");
    if (!res.ok) {
      showToast("Could not load MCP config");
      return;
    }
    cachedMcpConfig = await res.json();
    $("mcpStdioPre").textContent = JSON.stringify(cachedMcpConfig.stdioConfig, null, 2);
    $("mcpHttpPre").textContent = JSON.stringify(cachedMcpConfig.httpConfig, null, 2);
    $("mcpBackdrop").classList.remove("hidden");
  };
  $("mcpClose").onclick = () => $("mcpBackdrop").classList.add("hidden");
  $("mcpBackdrop").onclick = (e) => {
    if (e.target === $("mcpBackdrop")) $("mcpBackdrop").classList.add("hidden");
  };
  $("btnCopyStdioMcp").onclick = async () => {
    if (!cachedMcpConfig) return;
    await navigator.clipboard?.writeText(JSON.stringify(cachedMcpConfig.stdioConfig, null, 2)).catch(() => {});
    showToast("Copied stdio MCP config");
  };
  $("btnCopyHttpMcp").onclick = async () => {
    if (!cachedMcpConfig) return;
    await navigator.clipboard?.writeText(JSON.stringify(cachedMcpConfig.httpConfig, null, 2)).catch(() => {});
    showToast("Copied HTTP MCP config");
  };

  // Quit App
  $("btnQuit").onclick = async () => {
    await flushSave();
    const msg = state.changes.length > 0
      ? "You have " + state.changes.length + " uncommitted change(s). Stop the sandbox app? (Uncommitted changes are discarded unless committed first.)"
      : "Stop the sandboxed Note Taker app?";
    const ok = await showModal({
      title: "Quit SShell Notes",
      message: msg,
      confirmText: "Quit",
      danger: true,
    });
    if (!ok) return;
    await api("/__sshell/shutdown", { method: "POST" });
    document.body.innerHTML = '<div style="display:flex;height:100%;align-items:center;justify-content:center;color:var(--text-muted);font-family:var(--sans);">SShell Notes stopped. You can close this window.</div>';
  };

  // PWA Service Worker & Install App Prompt
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
  let deferredInstallPrompt = null;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    $("btnInstallApp").classList.remove("hidden");
  });
  $("btnInstallApp").onclick = async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    const { outcome } = await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    $("btnInstallApp").classList.add("hidden");
    if (outcome === "accepted") showToast("Installed SShell Notes as a desktop app!");
  };

  // Live SSE updates from host OverlayFs
  const es = new EventSource("/__sshell/events");
  let sseRefreshTimer = null;
  es.addEventListener("fs-change", (event) => {
    const change = JSON.parse(event.data);
    clearTimeout(sseRefreshTimer);
    sseRefreshTimer = setTimeout(async () => {
      if (state.reverting) return;
      await Promise.all([loadChanges(), loadNotes()]);
      if (!state.dirty && state.activePath && ["discard", "reset", "switch-workdir"].includes(change.type)) {
        await refreshAfterHostSync("Workspace updated");
      }
    }, 180);
  });

  // Boot UI
  setView(explorer ? "edit" : "split");
  if (explorer) {
    for (const id of ["btnViewEdit", "btnViewSplit", "btnViewPreview"]) $(id).classList.add("hidden");
  }
  Promise.all([loadVmInfo(), loadNotes(), loadChanges()]).then(() => {
    if (!explorer && state.notes.length > 0) {
      openNote(state.notes[0].path);
    }
  });
})();
</script>
</body>
</html>
`;
    return explorer ? html
        .replaceAll("SShell Notes", "SShell Explorer")
        .replaceAll("Sandboxed Note Taker", "Sandboxed File Explorer")
        .replaceAll("Search notes (Linux grep)...", "Filter files and folders...")
        .replaceAll("+ New Note", "+ New File")
        .replaceAll("New Blank Note", "New Text File")
        .replaceAll("Create Welcome Note", "Create Readme File")
        .replaceAll("Revert Note", "Revert Entry")
        .replaceAll("Write Markdown notes here...", "Edit UTF-8 text here...")
        .replaceAll("welcome.md", "readme.md")
        .replaceAll("Every note you write", "Every file change you make")
        .replaceAll("read/write notes", "read/write files")
        .replaceAll("All notes are already saved", "All files are already saved")
        .replaceAll("Saved all notes", "Saved all files")
        : html;
}
//# sourceMappingURL=desktop-ui.js.map