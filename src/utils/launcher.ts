import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface LaunchOptions {
  title?: string;
  width?: number;
  height?: number;
  /** Prefer opening in the default OS browser (e.g. for Safari "Add to Dock" PWA install) */
  preferBrowser?: boolean;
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

function spawnDetached(cmd: string, args: string[]): ChildProcess {
  const child = spawn(cmd, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
  return child;
}

function buildMacOsWebViewJxaScript(
  url: string,
  title: string,
  width: number,
  height: number,
): string {
  return `
ObjC.import("Cocoa");
ObjC.import("WebKit");

const app = $.NSApplication.sharedApplication;
app.setActivationPolicy($.NSApplicationActivationPolicyRegular);

// Standard macOS menu bar so Cmd+C/V/X/A/Z/W/Q work natively inside WKWebView
const mainMenu = $.NSMenu.alloc.init;

const appMenuItem = $.NSMenuItem.alloc.init;
mainMenu.addItem(appMenuItem);
const appMenu = $.NSMenu.alloc.init;
appMenu.addItemWithTitleActionKeyEquivalent("Quit " + ${JSON.stringify(title)}, "terminate:", "q");
appMenuItem.setSubmenu(appMenu);

const editMenuItem = $.NSMenuItem.alloc.init;
mainMenu.addItem(editMenuItem);
const editMenu = $.NSMenu.alloc.initWithTitle("Edit");
editMenu.addItemWithTitleActionKeyEquivalent("Undo", "undo:", "z");
editMenu.addItemWithTitleActionKeyEquivalent("Redo", "redo:", "Z");
editMenu.addItem($.NSMenuItem.separatorItem);
editMenu.addItemWithTitleActionKeyEquivalent("Cut", "cut:", "x");
editMenu.addItemWithTitleActionKeyEquivalent("Copy", "copy:", "c");
editMenu.addItemWithTitleActionKeyEquivalent("Paste", "paste:", "v");
editMenu.addItemWithTitleActionKeyEquivalent("Select All", "selectAll:", "a");
editMenuItem.setSubmenu(editMenu);

const winMenuItem = $.NSMenuItem.alloc.init;
mainMenu.addItem(winMenuItem);
const winMenu = $.NSMenu.alloc.initWithTitle("Window");
winMenu.addItemWithTitleActionKeyEquivalent("Close Window", "performClose:", "w");
winMenu.addItemWithTitleActionKeyEquivalent("Minimize", "performMiniaturize:", "m");
winMenuItem.setSubmenu(winMenu);

app.setMainMenu(mainMenu);

ObjC.registerSubclass({
  name: "SShellWindowDelegate",
  superclass: "NSObject",
  protocols: ["NSWindowDelegate"],
  methods: {
    "windowWillClose:": {
      types: ["void", ["id"]],
      implementation: function () {
        $.NSApplication.sharedApplication.terminate(null);
      },
    },
  },
});

const styleMask =
  $.NSWindowStyleMaskTitled |
  $.NSWindowStyleMaskClosable |
  $.NSWindowStyleMaskMiniaturizable |
  $.NSWindowStyleMaskResizable;

const rect = $.NSMakeRect(0, 0, ${width}, ${height});
const win = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(
  rect,
  styleMask,
  $.NSBackingStoreBuffered,
  false,
);
win.title = ${JSON.stringify(title)};
win.setMinSize($.NSMakeSize(720, 480));
win.center;

try {
  const dark = $.NSAppearance.appearanceNamed($.NSAppearanceNameDarkAqua);
  if (dark) win.appearance = dark;
  win.backgroundColor = $.NSColor.colorWithCalibratedRedGreenBlueAlpha(0.059, 0.067, 0.09, 1.0);
} catch (e) {}

const delegate = $.SShellWindowDelegate.alloc.init;
win.delegate = delegate;

const config = $.WKWebViewConfiguration.alloc.init;
const webView = $.WKWebView.alloc.initWithFrameConfiguration(
  win.contentView.bounds,
  config,
);
webView.autoresizingMask = $.NSViewWidthSizable | $.NSViewHeightSizable;
win.contentView.addSubview(webView);

const nsUrl = $.NSURL.URLWithString(${JSON.stringify(url)});
const req = $.NSURLRequest.requestWithURL(nsUrl);
webView.loadRequest(req);

win.makeKeyAndOrderFront(null);
app.activateIgnoringOtherApps(true);
app.run;
`;
}

function launchMacNativeWebView(
  url: string,
  options: LaunchOptions,
): LaunchResult | undefined {
  if (!fs.existsSync("/usr/bin/osascript")) return undefined;

  const title = options.title ?? "SShell Notes";
  const width = options.width ?? 1240;
  const height = options.height ?? 800;
  const script = buildMacOsWebViewJxaScript(url, title, width, height);

  const child = spawn("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], {
    stdio: "ignore",
  });

  let closed = false;
  child.on("exit", () => {
    if (!closed) {
      closed = true;
      options.onWindowClosed?.();
    }
  });
  child.on("error", () => {
    // Handled cleanly if osascript cannot start
  });

  return {
    mode: "native-webview",
    launcher: "macOS WKWebView",
    close: () => {
      if (!closed) {
        closed = true;
        child.kill("SIGTERM");
      }
    },
  };
}

/**
 * Open a localhost URL as a standalone native desktop window:
 * - macOS: Chrome/Edge/Brave `--app=` chromeless window, or native AppKit + WKWebView
 *   window (zero dependencies, works out of the box even with Safari-only Macs!).
 * - Windows: Microsoft Edge (`msedge.exe --app=`, preinstalled on Windows 10/11)
 *   or Chrome/Brave chromeless desktop window.
 * - Linux: Chrome/Chromium/Edge/Brave `--app=` chromeless window, or `xdg-open`.
 */
export function openNativeAppWindow(
  url: string,
  options: LaunchOptions = {},
): LaunchResult {
  const width = options.width ?? 1240;
  const height = options.height ?? 800;

  try {
    if (process.platform === "darwin") {
      if (options.preferBrowser) {
        spawnDetached("open", [url]);
        return { mode: "browser", launcher: "open" };
      }

      const home = os.homedir();
      const macBrowsers = [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        path.join(home, "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
        path.join(home, "Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"),
        path.join(home, "Applications/Brave Browser.app/Contents/MacOS/Brave Browser"),
      ];
      const browser = findFirstExisting(macBrowsers);
      if (browser) {
        spawnDetached(browser, [
          `--app=${url}`,
          `--window-size=${width},${height}`,
          "--new-window",
        ]);
        return { mode: "app-window", launcher: path.basename(browser) };
      }

      const nativeWin = launchMacNativeWebView(url, options);
      if (nativeWin) {
        return nativeWin;
      }

      spawnDetached("open", [url]);
      return { mode: "browser", launcher: "open" };
    }

    if (process.platform === "win32") {
      if (options.preferBrowser) {
        spawnDetached("cmd", ["/c", "start", "", url]);
        return { mode: "browser", launcher: "cmd start" };
      }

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
        spawnDetached(browser, [
          `--app=${url}`,
          `--window-size=${width},${height}`,
          "--new-window",
        ]);
        return { mode: "app-window", launcher: path.basename(browser) };
      }
      spawnDetached("cmd", ["/c", "start", "", url]);
      return { mode: "browser", launcher: "cmd start" };
    }

    // Linux / other POSIX
    if (options.preferBrowser) {
      spawnDetached("xdg-open", [url]);
      return { mode: "browser", launcher: "xdg-open" };
    }

    const linuxBrowser = findOnPath([
      "google-chrome",
      "google-chrome-stable",
      "chromium",
      "chromium-browser",
      "microsoft-edge",
      "brave-browser",
    ]);
    if (linuxBrowser) {
      spawnDetached(linuxBrowser, [
        `--app=${url}`,
        `--window-size=${width},${height}`,
        "--new-window",
      ]);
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
