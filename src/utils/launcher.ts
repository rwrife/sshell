import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface LaunchResult {
  mode: "app-window" | "browser" | "failed";
  launcher?: string;
  error?: string;
}

function findFirstExisting(candidates: string[]): string | undefined {
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function findOnPath(binaries: string[]): string | undefined {
  const pathEnv = process.env.PATH ?? "";
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const bin of binaries) {
    for (const dir of dirs) {
      const full = path.join(dir, bin);
      if (fs.existsSync(full)) return full;
    }
  }
  return undefined;
}

function spawnDetached(cmd: string, args: string[]): void {
  const child = spawn(cmd, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
}

/**
 * Open a localhost URL as a chromeless native-feeling app window when Chrome,
 * Edge, Brave, or Chromium is installed on macOS, Windows, or Linux; otherwise
 * fall back cleanly to the default OS browser.
 */
export function openNativeAppWindow(url: string): LaunchResult {
  try {
    if (process.platform === "darwin") {
      const macBrowsers = [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
      ];
      const browser = findFirstExisting(macBrowsers);
      if (browser) {
        spawnDetached(browser, [`--app=${url}`, "--new-window"]);
        return { mode: "app-window", launcher: path.basename(browser) };
      }
      spawnDetached("open", [url]);
      return { mode: "browser", launcher: "open" };
    }

    if (process.platform === "win32") {
      const programFiles = process.env["ProgramFiles"] ?? "C:\\Program Files";
      const programFilesX86 =
        process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
      const localAppData = process.env["LOCALAPPDATA"] ?? "";

      const winBrowsers = [
        path.join(
          programFilesX86,
          "Microsoft",
          "Edge",
          "Application",
          "msedge.exe",
        ),
        path.join(
          programFiles,
          "Microsoft",
          "Edge",
          "Application",
          "msedge.exe",
        ),
        path.join(
          programFiles,
          "Google",
          "Chrome",
          "Application",
          "chrome.exe",
        ),
        path.join(
          programFilesX86,
          "Google",
          "Chrome",
          "Application",
          "chrome.exe",
        ),
        localAppData
          ? path.join(
              localAppData,
              "Google",
              "Chrome",
              "Application",
              "chrome.exe",
            )
          : "",
        path.join(
          programFiles,
          "BraveSoftware",
          "Brave-Browser",
          "Application",
          "brave.exe",
        ),
      ];
      const browser = findFirstExisting(winBrowsers);
      if (browser) {
        spawnDetached(browser, [`--app=${url}`, "--new-window"]);
        return { mode: "app-window", launcher: path.basename(browser) };
      }
      spawnDetached("cmd", ["/c", "start", "", url]);
      return { mode: "browser", launcher: "cmd start" };
    }

    // Linux / other POSIX
    const linuxBrowser = findOnPath([
      "google-chrome",
      "google-chrome-stable",
      "chromium",
      "chromium-browser",
      "microsoft-edge",
      "brave-browser",
    ]);
    if (linuxBrowser) {
      spawnDetached(linuxBrowser, [`--app=${url}`, "--new-window"]);
      return { mode: "app-window", launcher: path.basename(linuxBrowser) };
    }
    spawnDetached("xdg-open", [url]);
    return { mode: "browser", launcher: "xdg-open" };
  } catch (err) {
    return {
      mode: "failed",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
