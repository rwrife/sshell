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
import { ensureDefaultExplorerDir } from "../apps/explorer/index.js";
import { generateAppIconPng } from "../apps/notes/pwa.js";
import type { DistroName } from "../backend/types.js";
import { generateAppIconIcns, generateAppIconIco } from "../utils/icons.js";

export interface PlatformSetupOptions {
  distro?: DistroName;
  skipDistro?: boolean;
}

export interface PlatformSetupResult {
  distro: DistroName;
  distroCached?: string;
  nodeVersion: string;
  platform: NodeJS.Platform;
}

export interface DesktopAppSpec {
  /** Short slug used for filenames & icons (e.g. "sshell-notes", "my-app") */
  id: string;
  /** Human-readable display name (e.g. "SShell Notes", "My Sandbox App") */
  name: string;
  /** Reverse-DNS macOS bundle identifier (e.g. "dev.sshell.notes") */
  bundleId: string;
  /** Short description for Windows shortcuts & Linux .desktop entries */
  description: string;
  /** App version string */
  version: string;
  /** Absolute path to executable to invoke (e.g. process.execPath or SEA binary) */
  executable: string;
  /** Arguments passed to `executable` when launched from the desktop icon */
  args: string[];
  /** Optional file extensions associated with the macOS .app (e.g. ["md"]) */
  documentExtensions?: string[];
  /** Optional custom macOS .icns bytes (defaults to sshell badge icon) */
  iconIcns?: Uint8Array;
  /** Optional custom Windows .ico bytes (defaults to sshell badge icon) */
  iconIco?: Uint8Array;
  /** Optional custom 512px PNG icon bytes for Linux (defaults to sshell badge icon) */
  iconPng?: Uint8Array;
  /** Install macOS .app in /Applications instead of ~/Applications */
  system?: boolean;
  /** Also create a Desktop shortcut on Windows (default true) */
  desktopShortcut?: boolean;
  /** Override target platform (primarily for testing) */
  platform?: NodeJS.Platform;
  /** Override base install directory (primarily for testing) */
  installRoot?: string;
}

export interface NotesInstallOptions {
  distro?: DistroName;
  skipDistro?: boolean;
  system?: boolean;
  desktopShortcut?: boolean;
  workdir?: string;
  platform?: NodeJS.Platform;
  installRoot?: string;
}

export interface NotesInstallResult {
  platform: NodeJS.Platform;
  installedPaths: string[];
  notesDir: string;
  distroCached?: string;
}

export type ExplorerInstallOptions = NotesInstallOptions;

export interface ExplorerInstallResult {
  platform: NodeJS.Platform;
  installedPaths: string[];
  workdir: string;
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
 * Resolve the Node/SEA command used to invoke `sshell <subArgs...>` from a GUI
 * desktop launcher (without relying on interactive shell PATH initialization).
 */
export function resolveSshellLauncherCommand(subArgs: string[]): {
  executable: string;
  args: string[];
} {
  if (isSeaRuntime()) {
    return {
      executable: process.execPath,
      args: subArgs,
    };
  }

  const selfDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(selfDir, "../cli.js"),
    path.resolve(selfDir, "../../dist/cli.js"),
  ];
  const cliJs = candidates.find((p) => fs.existsSync(p));
  if (cliJs) {
    return {
      executable: process.execPath,
      args: [cliJs, ...subArgs],
    };
  }

  const entry = process.argv[1] ? path.resolve(process.argv[1]) : "";
  return {
    executable: process.execPath,
    args: entry ? [entry, ...subArgs] : subArgs,
  };
}

function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function buildInfoPlist(spec: DesktopAppSpec): string {
  const docTypesXml =
    spec.documentExtensions && spec.documentExtensions.length > 0
      ? `  <key>CFBundleDocumentTypes</key>
  <array>
    <dict>
      <key>CFBundleTypeExtensions</key>
      <array>
${spec.documentExtensions.map((ext) => `        <string>${xmlEscape(ext)}</string>`).join("\n")}
      </array>
      <key>CFBundleTypeName</key>
      <string>Document</string>
      <key>CFBundleTypeRole</key>
      <string>Editor</string>
    </dict>
  </array>`
      : "";

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>${xmlEscape(spec.name)}</string>
  <key>CFBundleExecutable</key>
  <string>${xmlEscape(spec.id)}</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>${xmlEscape(spec.bundleId)}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${xmlEscape(spec.name)}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${xmlEscape(spec.version)}</string>
  <key>CFBundleVersion</key>
  <string>${xmlEscape(spec.version)}</string>
  <key>LSApplicationCategoryType</key>
  <string>public.app-category.productivity</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
${docTypesXml}
</dict>
</plist>
`;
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

/**
 * Core `sshell` platform setup (`sshell setup`):
 * Pre-caches the offline Linux VM distro image so `sshell` and apps built on
 * top of it boot instantaneously without network access.
 */
export async function runPlatformSetup(
  options: PlatformSetupOptions = {},
): Promise<PlatformSetupResult> {
  const distro: DistroName = options.distro ?? "alpine";
  let distroCached: string | undefined;
  if (!options.skipDistro) {
    distroCached = await fetchDistro(distro);
  }
  return {
    distro,
    distroCached,
    nodeVersion: process.version,
    platform: process.platform,
  };
}

/**
 * Reusable desktop app installer for ANY application built on top of `sshell`:
 * - macOS: creates `<Name>.app` bundle with `Info.plist`, `AppIcon.icns`, and
 *   a zero-Terminal launcher.
 * - Windows: creates Start Menu & Desktop `.lnk` shortcuts with a `.ico` icon
 *   and a hidden VBScript wrapper (no CMD window flash).
 * - Linux: creates `~/.local/share/applications/<id>.desktop` + 512px PNG icon.
 */
export async function installDesktopApp(
  spec: DesktopAppSpec,
): Promise<string[]> {
  const platform = spec.platform ?? process.platform;

  if (platform === "darwin") {
    const appsDir =
      spec.installRoot ??
      (spec.system ? "/Applications" : path.join(os.homedir(), "Applications"));
    const appBundle = path.join(appsDir, `${spec.name}.app`);
    const contentsDir = path.join(appBundle, "Contents");
    const macosDir = path.join(contentsDir, "MacOS");
    const resourcesDir = path.join(contentsDir, "Resources");

    await fsp.mkdir(macosDir, { recursive: true });
    await fsp.mkdir(resourcesDir, { recursive: true });

    await fsp.writeFile(
      path.join(contentsDir, "Info.plist"),
      buildInfoPlist(spec),
      "utf8",
    );
    await fsp.writeFile(
      path.join(resourcesDir, "AppIcon.icns"),
      spec.iconIcns ?? generateAppIconIcns(),
    );

    const cmdLine = [spec.executable, ...spec.args].map(shQuote).join(" ");
    const logDir = path.join(os.homedir(), "Library", "Logs");
    const logFile = path.join(logDir, `${spec.id}.log`);

    const launcherScript = `#!/bin/sh
# Generated by sshell — launches ${spec.name} with zero Terminal window
mkdir -p ${shQuote(logDir)}
exec ${cmdLine} >> ${shQuote(logFile)} 2>&1
`;

    const binPath = path.join(macosDir, spec.id);
    await fsp.writeFile(binPath, launcherScript, { mode: 0o755 });
    if (process.platform !== "win32") {
      await fsp.chmod(binPath, 0o755);
    }

    const now = new Date();
    await fsp.utimes(appBundle, now, now).catch(() => {});
    return [appBundle];
  }

  if (platform === "win32") {
    const localAppData =
      spec.installRoot ??
      process.env.LOCALAPPDATA ??
      path.join(os.homedir(), "AppData", "Local");
    const supportDir = path.join(localAppData, "sshell", "apps", spec.id);
    await fsp.mkdir(supportDir, { recursive: true });

    const iconPath = path.join(supportDir, `${spec.id}.ico`);
    await fsp.writeFile(iconPath, spec.iconIco ?? generateAppIconIco());

    const vbsQuote = (s: string) => `""${s.replace(/"/g, '""')}""`;
    const fullCmd = [spec.executable, ...spec.args].map(vbsQuote).join(" ");

    const vbsPath = path.join(supportDir, `launch-${spec.id}.vbs`);
    const vbsScript = `Set shell = CreateObject("WScript.Shell")\r\nshell.Run "${fullCmd}", 0, False\r\n`;
    await fsp.writeFile(vbsPath, vbsScript, "utf8");

    const installed = [supportDir];

    if (process.platform === "win32" && !spec.installRoot) {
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
      const startMenuLnk = path.join(startMenuDir, `${spec.name}.lnk`);
      await createWindowsShortcut(
        startMenuLnk,
        "wscript.exe",
        `"${vbsPath}"`,
        iconPath,
        spec.description,
      );
      installed.push(startMenuLnk);

      if (spec.desktopShortcut ?? true) {
        const desktopLnk = path.join(
          os.homedir(),
          "Desktop",
          `${spec.name}.lnk`,
        );
        await createWindowsShortcut(
          desktopLnk,
          "wscript.exe",
          `"${vbsPath}"`,
          iconPath,
          spec.description,
        );
        installed.push(desktopLnk);
      }
    }

    return installed;
  }

  // Linux / freedesktop.org
  const dataHome =
    spec.installRoot ??
    process.env.XDG_DATA_HOME ??
    path.join(os.homedir(), ".local", "share");
  const appsDir = path.join(dataHome, "applications");
  const iconsDir = path.join(dataHome, "icons", "hicolor", "512x512", "apps");

  await fsp.mkdir(appsDir, { recursive: true });
  await fsp.mkdir(iconsDir, { recursive: true });

  const iconPath = path.join(iconsDir, `${spec.id}.png`);
  await fsp.writeFile(iconPath, spec.iconPng ?? generateAppIconPng(512));

  const execLine = [spec.executable, ...spec.args]
    .map((a) => (/\s/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a))
    .join(" ");

  const desktopEntry = `[Desktop Entry]
Type=Application
Version=1.0
Name=${spec.name}
Comment=${spec.description}
Exec=${execLine}
Icon=${iconPath}
Terminal=false
Categories=Utility;Office;TextEditor;
StartupNotify=true
`;

  const desktopPath = path.join(appsDir, `${spec.id}.desktop`);
  await fsp.writeFile(desktopPath, desktopEntry, { mode: 0o755 });
  if (process.platform !== "win32") {
    await fsp.chmod(desktopPath, 0o755);
  }

  return [desktopPath, iconPath];
}

/**
 * Remove a desktop app launcher installed by `installDesktopApp()`.
 */
export async function uninstallDesktopApp(spec: {
  id: string;
  name: string;
  system?: boolean;
  platform?: NodeJS.Platform;
  installRoot?: string;
}): Promise<string[]> {
  const platform = spec.platform ?? process.platform;
  const removed: string[] = [];

  const removeIfExists = async (target: string): Promise<void> => {
    if (fs.existsSync(target)) {
      await fsp.rm(target, { recursive: true, force: true });
      removed.push(target);
    }
  };

  if (platform === "darwin") {
    const appsDir =
      spec.installRoot ??
      (spec.system ? "/Applications" : path.join(os.homedir(), "Applications"));
    await removeIfExists(path.join(appsDir, `${spec.name}.app`));
  } else if (platform === "win32") {
    const localAppData =
      spec.installRoot ??
      process.env.LOCALAPPDATA ??
      path.join(os.homedir(), "AppData", "Local");
    await removeIfExists(path.join(localAppData, "sshell", "apps", spec.id));
    if (!spec.installRoot) {
      const appData =
        process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming");
      await removeIfExists(
        path.join(
          appData,
          "Microsoft",
          "Windows",
          "Start Menu",
          "Programs",
          `${spec.name}.lnk`,
        ),
      );
      await removeIfExists(
        path.join(os.homedir(), "Desktop", `${spec.name}.lnk`),
      );
    }
  } else {
    const dataHome =
      spec.installRoot ??
      process.env.XDG_DATA_HOME ??
      path.join(os.homedir(), ".local", "share");
    await removeIfExists(path.join(dataHome, "applications", `${spec.id}.desktop`));
    await removeIfExists(
      path.join(dataHome, "icons", "hicolor", "512x512", "apps", `${spec.id}.png`),
    );
  }

  return removed;
}

/**
 * Separate installer path for the **SShell Notes** demo application
 * (`sshell app notes install` / `npm run setup:notes`).
 */
export async function installNotesDesktopApp(
  options: NotesInstallOptions = {},
): Promise<NotesInstallResult> {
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

  const subArgs = ["app", "notes", "--desktop"];
  if (options.workdir) {
    subArgs.push("--workdir", path.resolve(options.workdir));
  }
  const { executable, args } = resolveSshellLauncherCommand(subArgs);

  const installedPaths = await installDesktopApp({
    id: "sshell-notes",
    name: "SShell Notes",
    bundleId: "dev.sshell.notes",
    description:
      "Sandboxed Markdown Note Taker running inside an isolated Linux VM",
    version: pkg.version,
    executable,
    args,
    documentExtensions: ["md", "markdown"],
    system: options.system,
    desktopShortcut: options.desktopShortcut,
    platform,
    installRoot: options.installRoot,
  });

  return {
    platform,
    installedPaths,
    notesDir,
    distroCached,
  };
}

/**
 * Separate uninstaller path for the **SShell Notes** demo application
 * (`sshell app notes uninstall` / `npm run uninstall:notes`).
 */
export async function uninstallNotesDesktopApp(options: {
  system?: boolean;
  platform?: NodeJS.Platform;
  installRoot?: string;
} = {}): Promise<string[]> {
  return await uninstallDesktopApp({
    id: "sshell-notes",
    name: "SShell Notes",
    system: options.system,
    platform: options.platform,
    installRoot: options.installRoot,
  });
}

export async function installExplorerDesktopApp(
  options: ExplorerInstallOptions = {},
): Promise<ExplorerInstallResult> {
  const platform = options.platform ?? process.platform;
  const distroCached = options.skipDistro ? undefined : await fetchDistro(options.distro ?? "alpine");
  const workdir = options.workdir
    ? path.resolve(options.workdir)
    : options.installRoot
      ? path.join(options.installRoot, "SShell Explorer")
      : await ensureDefaultExplorerDir();
  if (options.installRoot) await fsp.mkdir(workdir, { recursive: true });
  const subArgs = ["app", "explorer", "--desktop", "--distro", options.distro ?? "alpine"];
  if (options.workdir) subArgs.push("--workdir", workdir);
  const command = resolveSshellLauncherCommand(subArgs);
  const installedPaths = await installDesktopApp({
    id: "sshell-explorer",
    name: "SShell Explorer",
    bundleId: "dev.sshell.explorer",
    description: "Sandboxed file explorer, text editor and image viewer",
    version: pkg.version,
    ...command,
    system: options.system,
    desktopShortcut: options.desktopShortcut,
    platform,
    installRoot: options.installRoot,
  });
  return { platform, installedPaths, workdir, distroCached };
}

export async function uninstallExplorerDesktopApp(options: {
  system?: boolean;
  platform?: NodeJS.Platform;
  installRoot?: string;
} = {}): Promise<string[]> {
  return uninstallDesktopApp({
    id: "sshell-explorer",
    name: "SShell Explorer",
    ...options,
  });
}
