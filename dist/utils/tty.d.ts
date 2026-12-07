import type { Pty, PtyEnd, Subprocess } from "unkernel";
export interface TerminalSize {
    cols: number;
    rows: number;
}
export declare function getTerminalSize(): TerminalSize;
export declare function isInteractiveTty(): boolean;
/**
 * Put process.stdin into raw mode when running in an interactive TTY, and
 * return an idempotent restore function that always restores the previous
 * terminal state.
 */
export declare function enterRawMode(): () => void;
export declare function exitCodeFromPtyEnd(end: PtyEnd): number;
/**
 * Wire a guest PTY to host stdin/stdout with raw mode and terminal resize
 * forwarding. Guarantees host terminal state is restored in a finally block.
 */
export declare function wirePtyToHost(pty: Pty): Promise<number>;
/**
 * Wire a non-PTY guest Subprocess (pipes) to host stdio for non-interactive
 * command execution.
 */
export declare function wireSubprocessToHost(sub: Subprocess): Promise<number>;
