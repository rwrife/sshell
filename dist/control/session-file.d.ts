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
export declare function getSessionFilePath(baseDir?: string): string;
/**
 * Record the currently running sshell desktop app / control server in an
 * owner-only file (`~/.sshell/session.json`, mode 0600) so external local MCP
 * clients (`sshell mcp`) can auto-discover and attach to the live sandbox VM.
 */
export declare function writeActiveSession(record: ActiveSessionRecord, baseDir?: string): Promise<string>;
/**
 * Read the active local session record if present and its owning PID is alive.
 */
export declare function readActiveSession(baseDir?: string): Promise<ActiveSessionRecord | null>;
/**
 * Remove `~/.sshell/session.json` only if it still points to `ownerPid`.
 */
export declare function clearActiveSession(ownerPid?: number, baseDir?: string): Promise<void>;
