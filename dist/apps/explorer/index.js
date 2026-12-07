import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runDesktopAppCli, startDesktopApp } from "../desktop.js";
import { NOTES_GUEST_HANDLER_SH } from "../notes/guest-handler.js";
import { EXPLORER_GUEST_ROUTES_SH } from "./guest-handler.js";
import { EXPLORER_APP_HTML } from "./ui.js";
export const DEFAULT_EXPLORER_HOST_PORT = 4322;
const definition = {
    id: "explorer",
    title: "SShell Explorer",
    defaultPort: DEFAULT_EXPLORER_HOST_PORT,
    handler: NOTES_GUEST_HANDLER_SH.replace("# ---- Routes ----", EXPLORER_GUEST_ROUTES_SH),
    html: EXPLORER_APP_HTML,
};
export async function ensureDefaultExplorerDir() {
    const dir = path.join(os.homedir(), "Documents", "SShell Explorer");
    await fsp.mkdir(dir, { recursive: true });
    return dir;
}
export function startExplorerApp(options, onShutdownRequested) {
    return startDesktopApp(definition, options, onShutdownRequested);
}
export function runExplorerAppCli(options) {
    return runDesktopAppCli(definition, options);
}
//# sourceMappingURL=index.js.map