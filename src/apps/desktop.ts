import { MemoryFs } from "unkernel";
import {
  resolveNetworkMode,
  SandboxSession,
} from "../backend/session.js";
import type { DistroName, NetworkMode } from "../backend/types.js";
import {
  startControlServer,
  type ControlServer,
} from "../control/server.js";
import { OverlayFs } from "../fs/overlay-fs.js";
import {
  openNativeAppWindow,
  type LaunchResult,
} from "../utils/launcher.js";
import {
  generateAppIconPng,
  NOTES_APP_ICON_SVG,
  NOTES_PWA_MANIFEST,
  NOTES_PWA_SW_JS,
} from "./notes/pwa.js";

export interface DesktopAppDefinition {
  id: string;
  title: string;
  defaultPort: number;
  handler: string;
  html: string;
}

export interface DesktopAppOptions {
  workdir: string;
  distro: DistroName;
  netMode?: NetworkMode;
  enableNet?: boolean;
  /** Number of virtual CPU cores (1..16, default 1) */
  cpus?: number;
  /** Fixed guest RAM in MiB (64..4096, default 2048) */
  memoryMiB?: number;
  /** Host localhost port (defaults to the app's preferred port; pass 0 for ephemeral) */
  port?: number;
  /** Skip automatically launching the native window / browser */
  noOpen?: boolean;
  /** Open in the default browser instead of a native app window (useful for Safari "Add to Dock" PWA) */
  preferBrowser?: boolean;
  /** Register running session in ~/.sshell/session.json for `sshell mcp --attach` */
  registerSession?: boolean;
  /** Optional custom directory for session.json (primarily for tests) */
  sessionDir?: string;
}

export interface RunningDesktopApp {
  readonly session: SandboxSession;
  readonly server: ControlServer;
  readonly guestPort: number;
  stop(): Promise<void>;
}

/**
 * Shared runtime for sandboxed desktop demos:
 * 1. Boots an isolated Linux VM (`unkernel`) with OverlayFs at `/work` and the
 *    read-only app + PWA bundle at `/app`.
 * 2. Starts BusyBox `nc -lk -s 127.0.0.1 -p 8080 -e /app/handler.sh` inside the
 *    guest VM so every file operation executes inside Linux over CoW.
 * 3. Exposes the guest app + authenticated Host Control API (`/__sshell/*`) on
 *    `127.0.0.1:<port>` over `vsock` (works completely offline).
 */
export async function startDesktopApp(
  definition: DesktopAppDefinition,
  options: DesktopAppOptions,
  onShutdownRequested?: () => void,
): Promise<RunningDesktopApp> {
  const overlay = new OverlayFs(options.workdir);
  const appFs = new MemoryFs();
  appFs.writeFile("/handler.sh", definition.handler, { mode: 0o755 });
  appFs.writeFile("/index.html", definition.html, { mode: 0o644 });
  const manifest = JSON.parse(NOTES_PWA_MANIFEST) as { name: string; short_name: string; description: string };
  manifest.name = manifest.short_name = definition.title;
  manifest.description = definition.title + " running in an offline Linux VM with Copy-on-Write protection.";
  appFs.writeFile("/manifest.webmanifest", JSON.stringify(manifest), { mode: 0o644 });
  appFs.writeFile("/sw.js", NOTES_PWA_SW_JS, { mode: 0o644 });
  appFs.writeFile("/icon.svg", NOTES_APP_ICON_SVG, { mode: 0o644 });
  appFs.writeFile("/icon-192.png", generateAppIconPng(192), { mode: 0o644 });
  appFs.writeFile("/icon-512.png", generateAppIconPng(512), { mode: 0o644 });

  const netMode = resolveNetworkMode(options);
  const session = await SandboxSession.start({
    distro: options.distro,
    netMode,
    cpus: options.cpus,
    memoryMiB: options.memoryMiB,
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
    "exec nc -lk -s 127.0.0.1 -p 8080 -e /app/handler.sh",
  ]);
  daemon.stdout.cancel().catch(() => {});
  daemon.stderr.cancel().catch(() => {});

  try {
    await session.waitForPort(8080, 10_000);
  } catch (err) {
    await daemon.close().catch(() => {});
    await session.stop();
    throw err;
  }

  let server: ControlServer;
  const commonServerOpts = {
    session,
    guestPort: 8080,
    appName: definition.id,
    registerSession: options.registerSession,
    sessionDir: options.sessionDir,
    onShutdownRequested,
  };
  try {
    if (options.port !== undefined) {
      server = await startControlServer({
        ...commonServerOpts,
        port: options.port,
      });
    } else {
      // Prefer a stable app-specific port so installed PWAs reconnect cleanly.
      try {
        server = await startControlServer({
          ...commonServerOpts,
          port: definition.defaultPort,
        });
      } catch (err) {
        const code = (err as { code?: unknown })?.code;
        if (code !== "EADDRINUSE") throw err;
        server = await startControlServer({
          ...commonServerOpts,
          port: 0,
        });
      }
    }
  } catch (err) {
    await daemon.close().catch(() => {});
    await session.stop();
    throw err;
  }

  let stopped = false;
  return {
    session,
    server,
    guestPort: 8080,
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
 * Run a demo app interactively from the CLI, opening a native desktop
 * window on macOS/Windows/Linux and keeping the VM running until closed or Quit.
 */
export async function runDesktopAppCli(definition: DesktopAppDefinition, options: DesktopAppOptions): Promise<number> {
  const title = definition.title;
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const app = await startDesktopApp(
    definition,
    { ...options, registerSession: options.registerSession ?? true },
    () => resolveDone(),
  );

  const onSignal = (): void => {
    resolveDone();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  const netMode = resolveNetworkMode(options);
  const netLabel =
    netMode === "full"
      ? "full (internet enabled)"
      : netMode === "local"
        ? "local (host 10.0.2.2 only)"
        : "none (offline, vsock only)";

  let launched: LaunchResult | undefined;
  try {
    process.stdout.write(
      `${title} running inside isolated ${options.distro} Linux VM\n` +
        `  App URL:  ${app.server.launchUrl}\n` +
        `  PWA URL:  ${app.server.url}/\n` +
        `  MCP URL:  ${app.server.mcpUrl} (or run "sshell mcp --attach")\n` +
        `  Workdir:  ${app.session.fs!.hostDir} (Copy-on-Write protected)\n` +
        `  Network:  ${netLabel}\n` +
        `  Close the app window, click Quit, or press Ctrl+C to stop.\n`,
    );

    if (!options.noOpen) {
      launched = openNativeAppWindow(app.server.launchUrl, {
        title,
        preferBrowser: options.preferBrowser,
        onWindowClosed: () => resolveDone(),
      });
      if (launched.mode === "native-webview") {
        process.stdout.write(`  Window:   Launched native desktop window (${launched.launcher})\n`);
      } else if (launched.mode === "app-window") {
        process.stdout.write(`  Window:   Launched chromeless app window (${launched.launcher})\n`);
      } else if (launched.mode === "browser") {
        process.stdout.write(
          `  Window:   Opened in default browser (${launched.launcher}) — tip: use "Add to Dock" / "Install App" for PWA mode\n`,
        );
      } else {
        process.stderr.write(
          `  Window:   Could not auto-open window (${launched.error ?? "unknown"}). Open the URL above manually.\n`,
        );
      }
    }

    await done;
    return 0;
  } finally {
    launched?.close?.();
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await app.stop();
  }
}
