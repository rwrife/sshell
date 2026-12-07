import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sea from "node:sea";
import { fileURLToPath } from "node:url";
import { fetchDistro } from "unkernel";
import pkg from "../../package.json" with { type: "json" };
import { ensureDefaultNotesDir } from "../apps/notes/index.js";
import { generateAppIconPng } from "../apps/notes/pwa.js";
import type { DistroName } from "../backend/types.js";
import { generateAppIconIcns, generateAppIconIco } from "../utils/icons.js";

export interface SetupOptions {
  distro?: DistroName;
  /** Skip pre-downloading the Linux distro image */
  skipDistro?: boolean;
  /** Install macOS app into /Applications instead of ~/Applications */
  system?: boolean;
  /** Create a Desktop shortcut on Windows/Linux (default true on Windows) */
  desktopShortcut?: boolean;
  /** Optional default workdir baked into the desktop launcher */
  workdir?: string;
  /** Override platform target (primarily for testing) */
  platform?: NodeJS.Platform;
  /** Override base install directory (primarily for testing) */
  installRoot?: string;
}

export interface SetupResult {
  platform: NodeJS.Platform;
  installedPaths: string[];
  notesDir: string;
  distroCached?: string;
}

function isSeaRuntime(): boolean {
  try {
    return sea.isSea();
  } catch {
    return false;
  }
}

/**
 * Resolve the executable and arguments that a desktop launcher should invoke
 * so GUI launches work reliably without inheriting interactive shell PATHs.
 */
function resolveLauncherCommand(workdir?: string): {
  executable: string;
  args: string[];
} {
  const appArgs = ["app", "notes", "--desktop"];
  if (workdir) {
    appArgs.push("--workdir", path.resolve(workdir));
  }

  if (isSeaRuntime()) {
    return {
      executable: process.execPath,
      args: appArgs,
    };
  }

  // Locate compiled dist/cli.js relative to this module (works for npm -g,
  // npm link, npx, and local repo checkouts)
  const selfDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(selfDir, "../cli.js"),
    path.resolve(selfDir, "../../dist/cli.js"),
  ];
  const cliJs = candidates.find((p) => fs.existsSync(p));
  if (cliJs) {
    return {
      executable: process.execPath,
      args: [cliJs, ...appArgs],
    };
  }

  // Fallback to argv[1] (e.g. tsx dev invocation)
  const entry = process.argv[1] ? path.resolve(process.argv[1]) : "";
  return {
    executable: process.execPath,
    args: entry ? [entry, ...appArgs] : appArgs,
  };
}

function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function buildInfoPlist(version: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>SShell Notes</string>
  <key>CFBundleExecutable</key>
  <string>sshell-notes</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>dev.sshell.notes</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>SShell Notes</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${version}</string>
  <key>CFBundleVersion</key>
  <string>${version}</string>
  <key>LSApplicationCategoryType</key>
  <string>public.app-category.productivity</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>CFBundleDocumentTypes</key>
  <array>
    <dict>
      <key>CFBundleTypeExtensions</key>
      <array>
        <string>md</string>
        <string>markdown</string>
      </array>
      <key>CFBundleTypeName</key>
      <string>Markdown Document</string>
      <key>CFBundleTypeRole</key>
      <string>Editor</string>
    </dict>
  </array>
</dict>
</plist>
`;
}

async function installMacApp(options: SetupOptions): Promise<string[]> {
  const appsDir =
    options.installRoot ??
    (options.system
      ? "/Applications"
      : path.join(os.homedir(), "Applications"));
  const appBundle = path.join(appsDir, "SShell Notes.app");
  const contentsDir = path.join(appBundle, "Contents");
  const macosDir = path.join(contentsDir, "MacOS");
  const resourcesDir = path.join(contentsDir, "Resources");

  await fsp.mkdir(macosDir, { recursive: true });
  await fsp.mkdir(resourcesDir, { recursive: true });

  await fsp.writeFile(
    path.join(contentsDir, "Info.plist"),
    buildInfoPlist(pkg.version),
    "utf8",
  );
  await fsp.writeFile(
    path.join(resourcesDir, "AppIcon.icns"),
    generateAppIconIcns(),
  );

  const { executable, args } = resolveLauncherCommand(options.workdir);
  const cmdLine = [executable, ...args].map(shQuote).join(" ");
  const logDir = path.join(os.homedir(), "Library", "Logs");
  const logFile = path.join(logDir, "sshell-notes.log");

  const launcherScript = `#!/bin/sh
# Generated by sshell setup — launches SShell Notes with zero Terminal window
mkdir -p ${shQuote(logDir)}
exec ${cmdLine} >> ${shQuote(logFile)} 2>&1
`;

  const binPath = path.join(macosDir, "sshell-notes");
  await fsp.writeFile(binPath, launcherScript, { mode: 0o755 });
  if (process.platform !== "win32") {
    await fsp.chmod(binPath, 0o755);
  }

  // Touch .app bundle so macOS Finder refreshes the custom icon immediately
  const now = new Date();
  await fsp.utimes(appBundle, now, now).catch(() => {});

  return [appBundle];
}

function createWindowsShortcut(
  shortcutPath: string,
  targetPath: string,
  args: string,
  iconPath: string,
  description: string,
): Promise<void> {
  const esc = (s: string) => s.replace(/'/g, "''");
  const ps = [
    "$ws = New-Object -ComObject WScript.Shell;",
    `$s = $ws.CreateShortcut('${esc(shortcutPath)}');`,
    `$s.TargetPath = '${esc(targetPath)}';`,
    `$s.Arguments = '${esc(args)}';`,
    `$s.IconLocation = '${esc(iconPath)},0';`,
    `$s.Description = '${esc(description)}';`,
    "$s.WindowStyle = 7;",
    "$s.Save();",
  ].join(" ");

  return new Promise((resolve, reject) => {
    execFile(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-Command", ps],
      { windowsHide: true },
      (err) => {
        if (err) reject(err);
        else resolve();
      },
    );
  });
}

async function installWindowsApp(options: SetupOptions): Promise<string[]> {
  const localAppData =
    options.installRoot ??
    process.env.LOCALAPPDATA ??
    path.join(os.homedir(), "AppData", "Local");
  const supportDir = path.join(localAppData, "sshell", "notes");
  await fsp.mkdir(supportDir, { recursive: true });

  const iconPath = path.join(supportDir, "sshell-notes.ico");
  await fsp.writeFile(iconPath, generateAppIconIco());

  const { executable, args } = resolveLauncherCommand(options.workdir);
  const vbsQuote = (s: string) => `""${s.replace(/"/g, '""')}""`;
  const fullCmd = [executable, ...args].map(vbsQuote).join(" ");

  // Hidden VBScript launcher prevents a black Command Prompt window from flashing
  const vbsPath = path.join(supportDir, "launch-notes.vbs");
  const vbsScript = `Set shell = CreateObject("WScript.Shell")\r\nshell.Run "${fullCmd}", 0, False\r\n`;
  await fsp.writeFile(vbsPath, vbsScript, "utf8");

  const installed = [supportDir];

  // Only invoke PowerShell WScript.Shell shortcut creation on real Windows hosts
  if (process.platform === "win32" && !options.installRoot) {
    const appData =
      process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming");
    const startMenuDir = path.join(
      appData,
      "Microsoft",
      "Windows",
      "Start Menu",
      "Programs",
    );
    await fsp.mkdir(startMenuDir, { recursive: true });
    const startMenuLnk = path.join(startMenuDir, "SShell Notes.lnk");
    await createWindowsShortcut(
      startMenuLnk,
      "wscript.exe",
      `"${vbsPath}"`,
      iconPath,
      "SShell Notes — Sandboxed Note Taker",
    );
    installed.push(startMenuLnk);

    if (options.desktopShortcut ?? true) {
      const desktopLnk = path.join(os.homedir(), "Desktop", "SShell Notes.lnk");
      await createWindowsShortcut(
        desktopLnk,
        "wscript.exe",
        `"${vbsPath}"`,
        iconPath,
        "SShell Notes — Sandboxed Note Taker",
      );
      installed.push(desktopLnk);
    }
  }

  return installed;
}

async function installLinuxApp(options: SetupOptions): Promise<string[]> {
  const dataHome =
    options.installRoot ??
    process.env.XDG_DATA_HOME ??
    path.join(os.homedir(), ".local", "share");
  const appsDir = path.join(dataHome, "applications");
  const iconsDir = path.join(dataHome, "icons", "hicolor", "512x512", "apps");

  await fsp.mkdir(appsDir, { recursive: true });
  await fsp.mkdir(iconsDir, { recursive: true });

  const iconPath = path.join(iconsDir, "sshell-notes.png");
  await fsp.writeFile(iconPath, generateAppIconPng(512));

  const { executable, args } = resolveLauncherCommand(options.workdir);
  const execLine = [executable, ...args]
    .map((a) => (/\s/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a))
    .join(" ");

  const desktopEntry = `[Desktop Entry]
Type=Application
Version=1.0
Name=SShell Notes
Comment=Sandboxed Markdown Note Taker running inside an isolated Linux VM
Exec=${execLine}
Icon=${iconPath}
Terminal=false
Categories=Utility;Office;TextEditor;
StartupNotify=true
`;

  const desktopPath = path.join(appsDir, "sshell-notes.desktop");
  await fsp.writeFile(desktopPath, desktopEntry, { mode: 0o755 });
  if (process.platform !== "win32") {
    await fsp.chmod(desktopPath, 0o755);
  }

  return [desktopPath, iconPath];
}

/**
 * Cross-platform npm-friendly setup command (`sshell setup`):
 * 1. Pre-caches the offline Linux distro image so first app launch is instant.
 * 2. Ensures the default `~/Documents/SShell Notes` workspace exists.
 * 3. Installs a native desktop app icon/launcher (macOS `.app`, Windows Start
 *    Menu & Desktop `.lnk` with `.ico`, or Linux `.desktop` entry + PNG icon).
 */
export async function runSetup(
  options: SetupOptions = {},
): Promise<SetupResult> {
  const platform = options.platform ?? process.platform;
  const distro: DistroName = options.distro ?? "alpine";
  let distroCached: string | undefined;

  if (!options.skipDistro) {
    distroCached = await fetchDistro(distro);
  }

  const notesDir = options.workdir
    ? path.resolve(options.workdir)
    : options.installRoot
      ? path.join(options.installRoot, "SShell Notes")
      : await ensureDefaultNotesDir();

  if (options.installRoot) {
    await fsp.mkdir(notesDir, { recursive: true });
  }

  let installedPaths: string[];
  if (platform === "darwin") {
    installedPaths = await installMacApp(options);
  } else if (platform === "win32") {
    installedPaths = await installWindowsApp(options);
  } else {
    installedPaths = await installLinuxApp(options);
  }

  return {
    platform,
    installedPaths,
    notesDir,
    distroCached,
  };
}

/**
 * Remove the desktop app launcher/icon installed by `sshell setup`.
 * Never deletes user notes in `~/Documents/SShell Notes`.
 */
export async function runUninstall(options: {
  system?: boolean;
  platform?: NodeJS.Platform;
  installRoot?: string;
} = {}): Promise<string[]> {
  const platform = options.platform ?? process.platform;
  const removed: string[] = [];

  const removeIfExists = async (target: string): Promise<void> => {
    if (fs.existsSync(target)) {
      await fsp.rm(target, { recursive: true, force: true });
      removed.push(target);
    }
  };

  if (platform === "darwin") {
    const appsDir =
      options.installRoot ??
      (options.system
        ? "/Applications"
        : path.join(os.homedir(), "Applications"));
    await removeIfExists(path.join(appsDir, "SShell Notes.app"));
  } else if (platform === "win32") {
    const localAppData =
      options.installRoot ??
      process.env.LOCALAPPDATA ??
      path.join(os.homedir(), "AppData", "Local");
    await removeIfExists(path.join(localAppData, "sshell", "notes"));
    if (!options.installRoot) {
      const appData =
        process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming");
      await removeIfExists(
        path.join(
          appData,
          "Microsoft",
          "Windows",
          "Start Menu",
          "Programs",
          "SShell Notes.lnk",
        ),
      );
      await removeIfExists(
        path.join(os.homedir(), "Desktop", "SShell Notes.lnk"),
      );
    }
  } else {
    const dataHome =
      options.installRoot ??
      process.env.XDG_DATA_HOME ??
      path.join(os.homedir(), ".local", "share");
    await removeIfExists(path.join(dataHome, "applications", "sshell-notes.desktop"));
    await removeIfExists(
      path.join(dataHome, "icons", "hicolor", "512x512", "apps", "sshell-notes.png"),
    );
  }

  return removed;
}
