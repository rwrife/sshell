import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runDesktopAppCli, startDesktopApp, type DesktopAppOptions, type RunningDesktopApp } from "../desktop.js";
import { NOTES_GUEST_HANDLER_SH } from "../notes/guest-handler.js";
import { EXPLORER_GUEST_ROUTES_SH } from "./guest-handler.js";
import { EXPLORER_APP_HTML } from "./ui.js";

export type ExplorerAppOptions = DesktopAppOptions;
export type RunningExplorerApp = RunningDesktopApp;
export const DEFAULT_EXPLORER_HOST_PORT = 4322;

const definition = {
  id: "explorer",
  title: "SShell Explorer",
  defaultPort: DEFAULT_EXPLORER_HOST_PORT,
  handler: NOTES_GUEST_HANDLER_SH.replace("# ---- Routes ----", EXPLORER_GUEST_ROUTES_SH),
  html: EXPLORER_APP_HTML,
};

export async function ensureDefaultExplorerDir(): Promise<string> {
  const dir = path.join(os.homedir(), "Documents", "SShell Explorer");
  await fsp.mkdir(dir, { recursive: true });
  return dir;
}

export function startExplorerApp(options: ExplorerAppOptions, onShutdownRequested?: () => void): Promise<RunningExplorerApp> {
  return startDesktopApp(definition, options, onShutdownRequested);
}

export function runExplorerAppCli(options: ExplorerAppOptions): Promise<number> {
  return runDesktopAppCli(definition, options);
}
