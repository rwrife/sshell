import type { CliOptions } from "../cli.js";
import { type InstanceRecord } from "./registry.js";
export declare function instanceRequest(record: InstanceRecord, endpoint: string, body?: unknown, timeout?: number): Promise<unknown>;
export declare function startInstance(opts: CliOptions): Promise<InstanceRecord>;
export declare function runInstanceWorker(name: string): Promise<number>;
export declare function runInstanceCommand(opts: CliOptions): Promise<number>;
