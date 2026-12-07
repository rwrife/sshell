import type { DistroName } from "../backend/types.js";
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
    /** Short slug used for filenames & icons (e.g. "vesyx-notes", "my-app") */
    id: string;
    /** Human-readable display name (e.g. "Vesyx Notes", "My Sandbox App") */
    name: string;
    /** Reverse-DNS macOS bundle identifier (e.g. "dev.vesyx.notes") */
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
    /** Optional custom macOS .icns bytes (defaults to vesyx badge icon) */
    iconIcns?: Uint8Array;
    /** Optional custom Windows .ico bytes (defaults to vesyx badge icon) */
    iconIco?: Uint8Array;
    /** Optional custom 512px PNG icon bytes for Linux (defaults to vesyx badge icon) */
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
/**
 * Resolve the Node/SEA command used to invoke `vesyx <subArgs...>` from a GUI
 * desktop launcher (without relying on interactive shell PATH initialization).
 */
export declare function resolveVesyxLauncherCommand(subArgs: string[]): {
    executable: string;
    args: string[];
};
/**
 * Core `vesyx` platform setup (`vesyx setup`):
 * Pre-caches the offline Linux VM distro image so `vesyx` and apps built on
 * top of it boot instantaneously without network access.
 */
export declare function runPlatformSetup(options?: PlatformSetupOptions): Promise<PlatformSetupResult>;
/**
 * Reusable desktop app installer for ANY application built on top of `vesyx`:
 * - macOS: creates `<Name>.app` bundle with `Info.plist`, `AppIcon.icns`, and
 *   a zero-Terminal launcher.
 * - Windows: creates Start Menu & Desktop `.lnk` shortcuts with a `.ico` icon
 *   and a hidden VBScript wrapper (no CMD window flash).
 * - Linux: creates `~/.local/share/applications/<id>.desktop` + 512px PNG icon.
 */
export declare function installDesktopApp(spec: DesktopAppSpec): Promise<string[]>;
/**
 * Remove a desktop app launcher installed by `installDesktopApp()`.
 */
export declare function uninstallDesktopApp(spec: {
    id: string;
    name: string;
    system?: boolean;
    platform?: NodeJS.Platform;
    installRoot?: string;
}): Promise<string[]>;
/**
 * Separate installer path for the **Vesyx Notes** demo application
 * (`vesyx app notes install` / `npm run setup:notes`).
 */
export declare function installNotesDesktopApp(options?: NotesInstallOptions): Promise<NotesInstallResult>;
/**
 * Separate uninstaller path for the **Vesyx Notes** demo application
 * (`vesyx app notes uninstall` / `npm run uninstall:notes`).
 */
export declare function uninstallNotesDesktopApp(options?: {
    system?: boolean;
    platform?: NodeJS.Platform;
    installRoot?: string;
}): Promise<string[]>;
export declare function installExplorerDesktopApp(options?: ExplorerInstallOptions): Promise<ExplorerInstallResult>;
export declare function uninstallExplorerDesktopApp(options?: {
    system?: boolean;
    platform?: NodeJS.Platform;
    installRoot?: string;
}): Promise<string[]>;
