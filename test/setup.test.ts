import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SandboxSession } from "../src/backend/session.js";
import { parseCliArgs } from "../src/cli.js";
import {
  installDesktopApp,
  installNotesDesktopApp,
  installExplorerDesktopApp,
  runPlatformSetup,
  uninstallDesktopApp,
  uninstallNotesDesktopApp,
  uninstallExplorerDesktopApp,
} from "../src/setup/install.js";
import { generateAppIconIcns, generateAppIconIco } from "../src/utils/icons.js";

describe("pure-JS native icon encoders", () => {
  it("generates a valid macOS .icns container with PNG chunks", () => {
    const icns = generateAppIconIcns();
    const magic = new TextDecoder().decode(icns.subarray(0, 4));
    const totalLen = new DataView(icns.buffer, icns.byteOffset).getUint32(4, false);
    const firstChunk = new TextDecoder().decode(icns.subarray(8, 12));

    expect(magic).toBe("icns");
    expect(totalLen).toBe(icns.byteLength);
    expect(firstChunk).toBe("ic07");
  });

  it("generates a valid Windows .ico container with embedded PNGs", () => {
    const ico = generateAppIconIco();
    const view = new DataView(ico.buffer, ico.byteOffset);
    expect(view.getUint16(0, true)).toBe(0);
    expect(view.getUint16(2, true)).toBe(1);
    expect(view.getUint16(4, true)).toBe(4);
    const firstOffset = view.getUint32(6 + 12, true);
    expect(firstOffset).toBe(70);
    expect(Array.from(ico.subarray(firstOffset, firstOffset + 4))).toEqual([
      0x89, 0x50, 0x4e, 0x47,
    ]);
  });
});

describe("core sshell setup & separate desktop app installers", () => {
  let tmpRoot: string;

  beforeEach(async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "sshell-setup-test-"));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  });

  it("automatically prepares a cold cache and reuses it offline without setup", async () => {
    vi.stubEnv("UNKERNEL_CACHE_DIR", tmpRoot);
    vi.stubEnv("UNKERNEL_RELEASE_URL", "");
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    const first = await SandboxSession.start({
      distro: "alpine",
      netMode: "none",
    });
    try {
      expect((await first.exec("/bin/echo", ["first launch"])).stdout.trim())
        .toBe("first launch");
      expect(stderr.mock.calls.filter(([text]) =>
        String(text).includes("Linux image automatically for first use"),
      )).toHaveLength(1);
    } finally {
      await first.stop();
    }

    stderr.mockClear();
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    const second = await SandboxSession.start({
      distro: "alpine",
      netMode: "none",
    });
    try {
      expect((await second.exec("/bin/echo", ["cached launch"])).stdout.trim())
        .toBe("cached launch");
      expect(fetch).not.toHaveBeenCalled();
      expect(stderr.mock.calls.some(([text]) =>
        String(text).includes("Linux image automatically for first use"),
      )).toBe(false);
    } finally {
      await second.stop();
    }
  }, 60_000);

  it("parses core setup vs separate notes install/uninstall CLI subcommands", () => {
    const setupOpts = parseCliArgs(["setup", "--skip-distro", "--distro", "debian"]);
    expect(setupOpts.mode).toBe("setup");
    expect(setupOpts.skipDistro).toBe(true);
    expect(setupOpts.distro).toBe("debian");

    const notesInstall = parseCliArgs([
      "app",
      "notes",
      "install",
      "--system",
      "--skip-distro",
      "--no-desktop-shortcut",
    ]);
    expect(notesInstall.mode).toBe("app");
    expect(notesInstall.appName).toBe("notes");
    expect(notesInstall.appAction).toBe("install");
    expect(notesInstall.system).toBe(true);
    expect(notesInstall.skipDistro).toBe(true);
    expect(notesInstall.desktopShortcut).toBe(false);

    const shorthandUninstall = parseCliArgs(["notes", "uninstall", "--system"]);
    expect(shorthandUninstall.mode).toBe("app");
    expect(shorthandUninstall.appName).toBe("notes");
    expect(shorthandUninstall.appAction).toBe("uninstall");
    expect(shorthandUninstall.system).toBe(true);

    const desktopOpts = parseCliArgs(["notes", "--desktop"]);
    expect(desktopOpts.mode).toBe("app");
    expect(desktopOpts.appName).toBe("notes");
    expect(desktopOpts.appAction).toBe("run");
    expect(desktopOpts.desktop).toBe(true);
    expect(desktopOpts.explicitWorkdir).toBe(false);
  });

  it("runs core platform setup without creating desktop app launchers", async () => {
    const res = await runPlatformSetup({ distro: "alpine", skipDistro: true });
    expect(res.distro).toBe("alpine");
    expect(res.nodeVersion).toMatch(/^v\d+/);
    expect(res.distroCached).toBeUndefined();
  });

  it("installs and uninstalls custom third-party apps built on sshell via installDesktopApp", async () => {
    const installed = await installDesktopApp({
      id: "demo-tool",
      name: "Demo Tool",
      bundleId: "com.example.demotool",
      description: "Custom app built on sshell",
      version: "1.0.0",
      executable: process.execPath,
      args: ["/tmp/demo-tool.js"],
      platform: "darwin",
      installRoot: tmpRoot,
    });

    const appBundle = path.join(tmpRoot, "Demo Tool.app");
    expect(installed).toEqual([appBundle]);
    const plist = await fsp.readFile(
      path.join(appBundle, "Contents", "Info.plist"),
      "utf8",
    );
    expect(plist).toContain("<string>Demo Tool</string>");
    expect(plist).toContain("<string>com.example.demotool</string>");

    const removed = await uninstallDesktopApp({
      id: "demo-tool",
      name: "Demo Tool",
      platform: "darwin",
      installRoot: tmpRoot,
    });
    expect(removed).toEqual([appBundle]);
  });

  it("creates and cleanly removes macOS SShell Notes.app bundle", async () => {
    const res = await installNotesDesktopApp({
      platform: "darwin",
      skipDistro: true,
      installRoot: tmpRoot,
    });

    const appBundle = path.join(tmpRoot, "SShell Notes.app");
    expect(res.installedPaths).toContain(appBundle);

    const plist = await fsp.readFile(
      path.join(appBundle, "Contents", "Info.plist"),
      "utf8",
    );
    expect(plist).toContain("<string>SShell Notes</string>");
    expect(plist).toContain("<string>AppIcon</string>");

    const icns = await fsp.readFile(
      path.join(appBundle, "Contents", "Resources", "AppIcon.icns"),
    );
    expect(new TextDecoder().decode(icns.subarray(0, 4))).toBe("icns");

    const launcher = await fsp.readFile(
      path.join(appBundle, "Contents", "MacOS", "sshell-notes"),
      "utf8",
    );
    expect(launcher).toContain("--desktop");

    const removed = await uninstallNotesDesktopApp({
      platform: "darwin",
      installRoot: tmpRoot,
    });
    expect(removed).toEqual([appBundle]);
    await expect(fsp.stat(appBundle)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("creates and cleanly removes Windows hidden VBScript launcher and .ico icon", async () => {
    const res = await installNotesDesktopApp({
      platform: "win32",
      skipDistro: true,
      installRoot: tmpRoot,
    });

    const supportDir = path.join(tmpRoot, "sshell", "apps", "sshell-notes");
    expect(res.installedPaths).toContain(supportDir);

    const vbs = await fsp.readFile(
      path.join(supportDir, "launch-sshell-notes.vbs"),
      "utf8",
    );
    expect(vbs).toContain("WScript.Shell");
    expect(vbs).toContain("--desktop");

    const ico = await fsp.readFile(path.join(supportDir, "sshell-notes.ico"));
    expect(ico.byteLength).toBeGreaterThan(100);

    const removed = await uninstallNotesDesktopApp({
      platform: "win32",
      installRoot: tmpRoot,
    });
    expect(removed).toContain(supportDir);
  });

  it("creates and cleanly removes Linux .desktop entry and PNG icon", async () => {
    const res = await installNotesDesktopApp({
      platform: "linux",
      skipDistro: true,
      installRoot: tmpRoot,
    });

    const desktopPath = path.join(tmpRoot, "applications", "sshell-notes.desktop");
    const iconPath = path.join(
      tmpRoot,
      "icons",
      "hicolor",
      "512x512",
      "apps",
      "sshell-notes.png",
    );
    expect(res.installedPaths).toEqual([desktopPath, iconPath]);

    const desktopContent = await fsp.readFile(desktopPath, "utf8");
    expect(desktopContent).toContain("Name=SShell Notes");
    expect(desktopContent).toContain("Terminal=false");
    expect(desktopContent).toContain("--desktop");

    const removed = await uninstallNotesDesktopApp({
      platform: "linux",
      installRoot: tmpRoot,
    });
    expect(removed).toEqual([desktopPath, iconPath]);
  });

  it.each(["darwin", "win32", "linux"] as const)("installs a separate Explorer launcher on %s without touching Notes or user files", async (platform) => {
    await installNotesDesktopApp({ platform, skipDistro: true, installRoot: tmpRoot });
    const res = await installExplorerDesktopApp({ platform, skipDistro: true, installRoot: tmpRoot });
    await fsp.writeFile(path.join(res.workdir, "keep.txt"), "Keep me");
    const launcherPath = platform === "darwin"
      ? path.join(tmpRoot, "SShell Explorer.app/Contents/MacOS/sshell-explorer")
      : platform === "win32"
        ? path.join(tmpRoot, "sshell/apps/sshell-explorer/launch-sshell-explorer.vbs")
        : path.join(tmpRoot, "applications/sshell-explorer.desktop");
    const launcher = await fsp.readFile(launcherPath, "utf8");
    expect(launcher).toContain("explorer");
    expect(launcher).toContain("--desktop");
    const removed = await uninstallExplorerDesktopApp({ platform, installRoot: tmpRoot });
    expect(removed.length).toBeGreaterThan(0);
    expect(await fsp.readFile(path.join(res.workdir, "keep.txt"), "utf8")).toBe("Keep me");
    const notesPath = platform === "darwin"
      ? path.join(tmpRoot, "SShell Notes.app")
      : platform === "win32"
        ? path.join(tmpRoot, "sshell/apps/sshell-notes")
        : path.join(tmpRoot, "applications/sshell-notes.desktop");
    expect(await fsp.stat(notesPath)).toBeTruthy();
  });
});
