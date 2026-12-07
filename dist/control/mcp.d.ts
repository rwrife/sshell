import type { SandboxSession } from "../backend/session.js";
export interface JsonRpcRequest {
    jsonrpc?: string;
    id?: string | number | null;
    method: string;
    params?: Record<string, unknown>;
}
export interface JsonRpcResponse {
    jsonrpc: "2.0";
    id: string | number | null;
    result?: unknown;
    error?: {
        code: number;
        message: string;
        data?: unknown;
    };
}
export declare const MCP_TOOLS: ({
    name: string;
    description: string;
    inputSchema: {
        type: string;
        properties: {
            command: {
                type: string;
                description: string;
            };
            cwd: {
                type: string;
                description: string;
            };
            path?: undefined;
            content?: undefined;
            paths?: undefined;
            force?: undefined;
        };
        required: string[];
    };
} | {
    name: string;
    description: string;
    inputSchema: {
        type: string;
        properties: {
            path: {
                type: string;
                description: string;
            };
            command?: undefined;
            cwd?: undefined;
            content?: undefined;
            paths?: undefined;
            force?: undefined;
        };
        required?: undefined;
    };
} | {
    name: string;
    description: string;
    inputSchema: {
        type: string;
        properties: {
            path: {
                type: string;
                description: string;
            };
            command?: undefined;
            cwd?: undefined;
            content?: undefined;
            paths?: undefined;
            force?: undefined;
        };
        required: string[];
    };
} | {
    name: string;
    description: string;
    inputSchema: {
        type: string;
        properties: {
            path: {
                type: string;
                description: string;
            };
            content: {
                type: string;
                description: string;
            };
            command?: undefined;
            cwd?: undefined;
            paths?: undefined;
            force?: undefined;
        };
        required: string[];
    };
} | {
    name: string;
    description: string;
    inputSchema: {
        type: string;
        properties: {
            command?: undefined;
            cwd?: undefined;
            path?: undefined;
            content?: undefined;
            paths?: undefined;
            force?: undefined;
        };
        required?: undefined;
    };
} | {
    name: string;
    description: string;
    inputSchema: {
        type: string;
        properties: {
            paths: {
                type: string;
                items: {
                    type: string;
                };
                description: string;
            };
            force: {
                type: string;
                description: string;
            };
            command?: undefined;
            cwd?: undefined;
            path?: undefined;
            content?: undefined;
        };
        required?: undefined;
    };
})[];
export declare function handleMcpMessage(session: SandboxSession, req: JsonRpcRequest): Promise<JsonRpcResponse | null>;
/**
 * Run a zero-dependency MCP (Model Context Protocol) JSON-RPC 2.0 server over
 * stdio backed directly by a local SandboxSession.
 */
export declare function runMcpServer(session: SandboxSession): Promise<void>;
export interface McpBridgeOptions {
    /** Explicit live server MCP URL (e.g. http://127.0.0.1:4321/__sshell/mcp) */
    mcpUrl?: string;
    /** Explicit Bearer token for the live server */
    token?: string;
    /** Optional custom session file directory (primarily for testing) */
    sessionDir?: string;
}
/**
 * Forward a single JSON-RPC request to a live running sshell Control Server's
 * Streamable HTTP `/__sshell/mcp` endpoint (auto-discovering `~/.sshell/session.json`
 * when no explicit URL/token is provided).
 */
export declare function forwardMcpToLiveSession(req: JsonRpcRequest, options?: McpBridgeOptions): Promise<JsonRpcResponse | null>;
/**
 * Stdio-to-HTTP MCP bridge: allows any stdio MCP client (Claude Desktop,
 * Cursor, Antigravity, Codex) to talk directly to a live running SShell Notes
 * or `sshell serve` VM, dynamically following `~/.sshell/session.json`.
 */
export declare function runMcpBridge(options?: McpBridgeOptions): Promise<void>;
