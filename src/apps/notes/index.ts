import { MemoryFs } from "unkernel";
import { SandboxSession } from "../../backend/session.js";
import type { DistroName } from "../../backend/types.js";
import {
  startControlServer,
  type ControlServer,
} from "../../control/server.js";
import { OverlayFs } from "../../fs/overlay-fs.js";
import { openNativeAppWindow } from "../../utils/launcher.js";
import { NOTES_GUEST_HANDLER_SH } from "./guest-handler.js";
import { NOTES_APP_HTML } from "./ui.js";

export const NOTES_GUEST_PORT = 8080;

export interface NotesAppOptions {
  workdir: string;
  distro: DistroName;
  enableNet: boolean;
  /** Host localhost port (0 = auto-assign) */
  port?: number;
  /** Skip automatically launching the native browser/app window */
  noOpen?: boolean;
}

export interface RunningNotesApp {
  readonly session: SandboxSession;
  readonly server: ControlServer;
  readonly guestPort: number;
  stop(): Promise<void>;
}

/**
 * Start the sandboxed Note Taker app:
 * 1. Boots an isolated Linux VM (`unkernel`) with OverlayFs at `/work` and the
 *    read-only Note Taker app bundle at `/app`.
 * 2. Starts BusyBox `nc -lk -s 127.0.0.1 -p 8080 -e /app/handler.sh` inside the
 *    guest VM so every note operation executes inside Linux over CoW.
 * 3. Exposes the guest app + authenticated Host Control API (`/__sshell/*`) on
 *    `127.0.0.1:<port>` over `vsock` (works completely offline).
 */
export async function startNotesApp(
  options: NotesAppOptions,
  onShutdownRequested?: () => void,
): Promise<RunningNotesApp> {
  const overlay = new OverlayFs(options.workdir);
  const appFs = new MemoryFs();
  appFs.writeFile("/handler.sh", NOTES_GUEST_HANDLER_SH, { mode: 0o755 });
  appFs.writeFile("/index.html", NOTES_APP_HTML, { mode: 0o644 });

  const session = await SandboxSession.start({
    distro: options.distro,
    enableNet: options.enableNet,
    fs: overlay,
    extraMounts: [
      {
        guestPath: "/app",
        fs: appFs,
        options: { readOnly: true },
      },
    ],
  });

  // Launch the persistent HTTP server inside the isolated Linux VM
  const daemon = await session.spawnPipes("/bin/sh", [
    "-c",
    `exec nc -lk -s 127.0.0.1 -p ${NOTES_GUEST_PORT} -e /app/handler.sh`,
  ]);
  // Drain daemon stdout/stderr in background so the pipe never blocks
  daemon.stdout.cancel().catch(() => {});
  daemon.stderr.cancel().catch(() => {});

  try {
    await session.waitForPort(NOTES_GUEST_PORT, 10_000);
  } catch (err) {
    await daemon.close().catch(() => {});
    await session.stop();
    throw err;
  }

  let server: ControlServer;
  try {
    server = await startControlServer({
      session,
      port: options.port ?? 0,
      guestPort: NOTES_GUEST_PORT,
      onShutdownRequested,
    });
  } catch (err) {
    await daemon.close().catch(() => {});
    await session.stop();
    throw err;
  }

  let stopped = false;
  return {
    session,
    server,
    guestPort: NOTES_GUEST_PORT,
    async stop() {
      if (stopped) return;
      stopped = true;
      await server.close().catch(() => {});
      await daemon.close().catch(() => {});
      await session.stop();
    },
  };
}

/**
 * Run the Note Taker app interactively from the CLI, opening a native app
 * window on macOS/Windows/Linux and keeping the VM running until Ctrl+C or Quit.
 */
export async function runNotesAppCli(options: NotesAppOptions): Promise<number> {
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const app = await startNotesApp(options, () => resolveDone());

  const onSignal = (): void => {
    resolveDone();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  try {
    process.stdout.write(
      `SShell Notes running inside isolated ${options.distro} Linux VM\n` +
        `  App URL:  ${app.server.launchUrl}\n` +
        `  Workdir:  ${app.session.fs.hostDir} (Copy-on-Write protected)\n` +
        `  Network:  ${options.enableNet ? "enabled" : "offline (vsock only)"}\n` +
        `  Press Ctrl+C or click Quit in the app to stop.\n`,
    );

    if (!options.noOpen) {
      const launched = openNativeAppWindow(app.server.launchUrl);
      if (launched.mode === "app-window") {
        process.stdout.write(`  Window:   Launched native app window (${launched.launcher})\n`);
      } else if (launched.mode === "browser") {
        process.stdout.write(`  Window:   Opened in default browser (${launched.launcher})\n`);
      } else {
        process.stderr.write(
          `  Window:   Could not auto-open browser (${launched.error ?? "unknown"}). Open the URL above manually.\n`,
        );
      }
    }

    await done;
    return 0;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await app.stop();
  }
}
