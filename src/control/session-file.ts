import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export interface ActiveSessionRecord {
  pid: number;
  app: string;
  url: string;
  mcpUrl: string;
  token: string;
  workdir: string;
  distro: string;
  startedAt: string;
}

export function getSessionFilePath(baseDir?: string): string {
  const dir = baseDir ?? path.join(os.homedir(), ".sshell");
  return path.join(dir, "session.json");
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but belongs to another user
    return (err as { code?: string })?.code === "EPERM";
  }
}

/**
 * Record the currently running sshell desktop app / control server in an
 * owner-only file (`~/.sshell/session.json`, mode 0600) so external local MCP
 * clients (`sshell mcp`) can auto-discover and attach to the live sandbox VM.
 */
export async function writeActiveSession(
  record: ActiveSessionRecord,
  baseDir?: string,
): Promise<string> {
  const filePath = getSessionFilePath(baseDir);
  const dir = path.dirname(filePath);
  await fsp.mkdir(dir, { recursive: true });
  if (process.platform !== "win32") {
    await fsp.chmod(dir, 0o700).catch(() => {});
  }
  const tmpPath = `${filePath}.tmp-${process.pid}`;
  await fsp.writeFile(tmpPath, JSON.stringify(record, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  if (process.platform !== "win32") {
    await fsp.chmod(tmpPath, 0o600).catch(() => {});
  }
  await fsp.rename(tmpPath, filePath);
  return filePath;
}

/**
 * Read the active local session record if present and its owning PID is alive.
 */
export async function readActiveSession(
  baseDir?: string,
): Promise<ActiveSessionRecord | null> {
  const filePath = getSessionFilePath(baseDir);
  try {
    const raw = await fsp.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<ActiveSessionRecord>;
    if (
      typeof parsed.pid !== "number" ||
      typeof parsed.url !== "string" ||
      typeof parsed.mcpUrl !== "string" ||
      typeof parsed.token !== "string"
    ) {
      return null;
    }
    if (!isPidAlive(parsed.pid)) {
      return null;
    }
    return parsed as ActiveSessionRecord;
  } catch {
    return null;
  }
}

/**
 * Remove `~/.sshell/session.json` only if it still points to `ownerPid`.
 */
export async function clearActiveSession(
  ownerPid: number = process.pid,
  baseDir?: string,
): Promise<void> {
  const filePath = getSessionFilePath(baseDir);
  if (!fs.existsSync(filePath)) return;
  try {
    const raw = await fsp.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as { pid?: number };
    if (parsed.pid === ownerPid) {
      await fsp.unlink(filePath).catch(() => {});
    }
  } catch {
    // Ignore parse/race errors on cleanup
  }
}
