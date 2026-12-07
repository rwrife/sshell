import type { SandboxBackend, SandboxOptions } from "./types.js";
export declare class UnkernelBackend implements SandboxBackend {
    run(options: SandboxOptions): Promise<number>;
}
