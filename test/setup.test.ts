import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseCliArgs } from "../src/cli.js";
import { runSetup, runUninstall } from "../src/setup/install.js";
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
    expect(view.getUint16(0, true)).toBe(0); // reserved
    expect(view.getUint16(2, true)).toBe(1); // ICO type
    expect(view.getUint16(4, true)).toBe(4); // 32, 64, 128, 256px
    // First image payload offset starts right after 6 + 4*16 = 70 bytes and begins with PNG header
    const firstOffset = view.getUint32(6 + 12, true);
    expect(firstOffset).toBe(70);
    expect(Array.from(ico.subarray(firstOffset, firstOffset + 4))).toEqual([
      0x89, 0x50, 0x4e, 0x47,
    ]);
  });
});

describe("cross-platform sshell setup & uninstall", () => {
  let tmpRoot: string;

  beforeEach(async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "sshell-setup-test-"));
  });

  afterEach(async () => {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  });

  it("parses setup, uninstall, and --desktop flags", () => {
    const setupOpts = parseCliArgs([
      "setup",
      "--system",
      "--skip-distro",
      "--no-desktop-shortcut",
    ]);
    expect(setupOpts.mode).toBe("setup");
    expect(setupOpts.system).toBe(true);
    expect(setupOpts.skipDistro).toBe(true);
    expect(setupOpts.desktopShortcut).toBe(false);

    const desktopOpts = parseCliArgs(["notes", "--desktop"]);
    expect(desktopOpts.mode).toBe("app");
    expect(desktopOpts.appName).toBe("notes");
    expect(desktopOpts.desktop).toBe(true);
    expect(desktopOpts.explicitWorkdir).toBe(false);

    const uninstallOpts = parseCliArgs(["uninstall", "--system"]);
    expect(uninstallOpts.mode).toBe("uninstall");
    expect(uninstallOpts.system).toBe(true);
  });

  it("creates and cleanly removes macOS SShell Notes.app bundle", async () => {
    const res = await runSetup({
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

    const removed = await runUninstall({
      platform: "darwin",
      installRoot: tmpRoot,
    });
    expect(removed).toEqual([appBundle]);
    await expect(fsp.stat(appBundle)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("creates and cleanly removes Windows hidden VBScript launcher and .ico icon", async () => {
    const res = await runSetup({
      platform: "win32",
      skipDistro: true,
      installRoot: tmpRoot,
    });

    const supportDir = path.join(tmpRoot, "sshell", "notes");
    expect(res.installedPaths).toContain(supportDir);

    const vbs = await fsp.readFile(
      path.join(supportDir, "launch-notes.vbs"),
      "utf8",
    );
    expect(vbs).toContain("WScript.Shell");
    expect(vbs).toContain("--desktop");

    const ico = await fsp.readFile(path.join(supportDir, "sshell-notes.ico"));
    expect(ico.byteLength).toBeGreaterThan(100);

    const removed = await runUninstall({
      platform: "win32",
      installRoot: tmpRoot,
    });
    expect(removed).toContain(supportDir);
  });

  it("creates and cleanly removes Linux .desktop entry and PNG icon", async () => {
    const res = await runSetup({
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

    const removed = await runUninstall({
      platform: "linux",
      installRoot: tmpRoot,
    });
    expect(removed).toEqual([desktopPath, iconPath]);
  });
});
