export interface LaunchOptions {
    title?: string;
    width?: number;
    height?: number;
    /** Prefer opening in the default OS browser (e.g. for Safari "Add to Dock" PWA install) */
    preferBrowser?: boolean;
    /** PNG icon for the running macOS app's Dock tile. Defaults to the SShell icon. */
    iconPng?: Uint8Array;
    /** Called when a managed native window (such as macOS WKWebView) is closed by the user */
    onWindowClosed?: () => void;
}
export interface LaunchResult {
    mode: "native-webview" | "app-window" | "browser" | "failed";
    launcher?: string;
    error?: string;
    /** Close the native window process if managed by sshell */
    close?: () => void;
}
/**
 * Open a localhost URL as a standalone native desktop window:
 * - macOS: native AppKit + WKWebView with a Dock icon; a chromeless browser
 *   window is the fallback when the system script runner is unavailable.
 * - Windows: Microsoft Edge (`msedge.exe --app=`, preinstalled on Windows 10/11)
 *   or Chrome/Brave chromeless desktop window.
 * - Linux: Chrome/Chromium/Edge/Brave `--app=` chromeless window, or `xdg-open`.
 */
export declare function openNativeAppWindow(url: string, options?: LaunchOptions): LaunchResult;
