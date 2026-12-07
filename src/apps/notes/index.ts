import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  runDesktopAppCli,
  startDesktopApp,
  type DesktopAppOptions,
  type RunningDesktopApp,
} from "../desktop.js";
import { NOTES_GUEST_HANDLER_SH } from "./guest-handler.js";
import { NOTES_APP_HTML } from "./ui.js";

export const NOTES_GUEST_PORT = 8080;
export const DEFAULT_NOTES_HOST_PORT = 4321;
export type NotesAppOptions = DesktopAppOptions;
export type RunningNotesApp = RunningDesktopApp;

const definition = {
  id: "notes",
  title: "SShell Notes",
  defaultPort: DEFAULT_NOTES_HOST_PORT,
  handler: NOTES_GUEST_HANDLER_SH,
  html: NOTES_APP_HTML,
};

export async function ensureDefaultNotesDir(): Promise<string> {
  const dir = path.join(os.homedir(), "Documents", "SShell Notes");
  await fsp.mkdir(dir, { recursive: true });
  if ((await fsp.readdir(dir)).length === 0) {
    await fsp.writeFile(path.join(dir, "Welcome.md"), `# Welcome to SShell Notes

This desktop app runs **inside an isolated, offline Linux WebAssembly VM** (\`unkernel\`) with a Copy-on-Write filesystem protecting your files.

## Quick Tips
- **New Note**: Click **+ New Note** or press \`Cmd/Ctrl + N\` — creates a \`.md\` file in the active folder.
- **Live Preview**: Switch between **Edit**, **Split**, and **Preview** in the top bar.
- **Review & Save to Disk**: Edits stay safely in VM memory until you click **Save to Disk** (\`Cmd/Ctrl + Shift + S\`) or inspect unified diffs via the **uncommitted** pill.
- **Open Folder…**: Switch to any folder of \`.md\` notes on your computer from the bottom-left sidebar.
- **Built-in Linux Shell**: Click **Shell** in the top bar to run real Linux commands (\`uname -a\`, \`ls -la\`, \`grep\`) inside the sandbox.
`, "utf8");
  }
  return dir;
}

export function startNotesApp(options: NotesAppOptions, onShutdownRequested?: () => void): Promise<RunningNotesApp> {
  return startDesktopApp(definition, options, onShutdownRequested);
}

export function runNotesAppCli(options: NotesAppOptions): Promise<number> {
  return runDesktopAppCli(definition, options);
}
