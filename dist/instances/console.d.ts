import type { Duplex } from "node:stream";
import type { Pty } from "unkernel";
/** Owns and drains the PTY even while no terminal is attached. */
export declare class InstanceConsole {
    private readonly pty;
    private tail;
    private client?;
    private exitCode?;
    readonly ended: Promise<number>;
    constructor(pty: Pick<Pty, "output" | "ended" | "write" | "resize">);
    output(): string;
    private drain;
    connect(socket: Duplex, head: Buffer): void;
    close(): void;
}
export declare function attachConsole(record: {
    url: string;
    token: string;
}): Promise<number>;
