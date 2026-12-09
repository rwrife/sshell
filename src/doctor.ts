import { lookup } from "node:dns/promises";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { defaultLayerCacheDir } from "./presets/layer-cache.js";

export type DoctorStatus = "pass" | "warn" | "fail";

export interface DoctorCheck {
  id: string;
  status: DoctorStatus;
  message: string;
}

export interface DoctorReport {
  version: 1;
  ok: boolean;
  checks: DoctorCheck[];
}

export interface DoctorOptions {
  platform?: NodeJS.Platform;
  nodeVersion?: string;
  baseImageCacheDir?: string;
  cacheDir?: string;
  lookupHost?: (hostname: string) => Promise<unknown>;
}

async function checkDns(lookupHost: (hostname: string) => Promise<unknown>): Promise<boolean> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      lookupHost("registry.npmjs.org"),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("DNS lookup timed out")), 3000);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

const SUPPORTED_PLATFORMS = new Set<NodeJS.Platform>([
  "linux",
  "darwin",
  "win32",
]);

async function findWritableAncestor(target: string): Promise<boolean> {
  let current = path.resolve(target);
  while (true) {
    try {
      const stat = await fs.stat(current);
      if (!stat.isDirectory()) return false;
      await fs.access(current, fs.constants.R_OK | fs.constants.W_OK);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") return false;
    }

    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

function defaultBaseImageCacheDir(): string {
  if (process.env.UNKERNEL_CACHE_DIR) {
    return path.resolve(process.env.UNKERNEL_CACHE_DIR);
  }
  const cacheHome =
    process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
  return path.join(cacheHome, "unkernel");
}

async function checkCacheDirectory(
  cacheDir: string,
  id: string,
  label: string,
): Promise<DoctorCheck> {
  try {
    const stat = await fs.stat(cacheDir);
    if (!stat.isDirectory()) {
      return {
        id,
        status: "warn",
        message: `${label} path exists but is not a directory.`,
      };
    }
    await fs.access(cacheDir, fs.constants.R_OK | fs.constants.W_OK);
    return {
      id,
      status: "pass",
      message: `${label} directory is readable and writable.`,
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      const writable = await findWritableAncestor(path.dirname(cacheDir));
      return {
        id,
        status: writable ? "pass" : "warn",
        message: writable
          ? `${label} has not been created yet; its parent directory is writable.`
          : `${label} has not been created and no writable parent directory was found.`,
      };
    }
    return {
      id,
      status: "warn",
      message: `${label} directory could not be inspected.`,
    };
  }
}

export async function runDoctor(
  options: DoctorOptions = {},
): Promise<DoctorReport> {
  const platform = options.platform ?? process.platform;
  const version = options.nodeVersion ?? process.versions.node;
  const major = Number(version.split(".")[0]);
  const checks: DoctorCheck[] = [
    {
      id: "node",
      status: Number.isInteger(major) && major >= 24 ? "pass" : "fail",
      message: `Node.js ${version} (Vesyx requires >=24.0.0).`,
    },
    {
      id: "platform",
      status: SUPPORTED_PLATFORMS.has(platform) ? "pass" : "fail",
      message: SUPPORTED_PLATFORMS.has(platform)
        ? `Host platform ${platform} is supported.`
        : `Host platform ${platform} is not supported; use Windows, macOS, or Linux.`,
    },
    await checkCacheDirectory(
      options.baseImageCacheDir ?? defaultBaseImageCacheDir(),
      "base-image-cache",
      "Linux image cache",
    ),
    await checkCacheDirectory(
      options.cacheDir ?? defaultLayerCacheDir(),
      "preset-cache",
      "Preset cache",
    ),
  ];

  if (await checkDns(options.lookupHost ?? ((hostname) => lookup(hostname)))) {
    checks.push({
      id: "network-dns",
      status: "pass",
      message: "DNS lookup for the npm registry succeeded; internet access may still be restricted.",
    });
  } else {
    checks.push({
      id: "network-dns",
      status: "warn",
      message: "Could not resolve the npm registry; downloads may require network or DNS access.",
    });
  }

  return {
    version: 1,
    ok: checks.every((check) => check.status !== "fail"),
    checks,
  };
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines = ["Vesyx doctor"];
  for (const check of report.checks) {
    const label = check.status.toUpperCase();
    lines.push(`  ${label.padEnd(4)} ${check.message}`);
  }
  lines.push(
    report.ok
      ? "\nRequired runtime checks passed. Warnings describe optional capabilities."
      : "\nOne or more required runtime checks failed.",
  );
  return `${lines.join("\n")}\n`;
}
