import { type LaunchPreset } from "../presets/index.js";
import { SandboxSession, type SandboxSessionOptions } from "./session.js";
import type { SandboxBackend, SandboxOptions } from "./types.js";
export interface StartWithPresetsOptions extends SandboxSessionOptions {
    presets?: readonly LaunchPreset[];
    env?: Record<string, string>;
    useCache?: boolean;
    rebuildCache?: boolean;
    cacheDir?: string;
    log?: (msg: string) => void;
}
/**
 * Start a SandboxSession with optional premade launch presets.
 *
 * When `useCache !== false` (default), resolves or builds a Docker-style
 * distro-scoped sparse ext4 layer chain and attaches the cached leaf image
 * read-only via `openDisk(path, { snapshot: true })` (in-memory CowDisk).
 * Multiple concurrent instances share the same cached layer with zero
 * redownloads while keeping runtime changes strictly ephemeral.
 */
export declare function startSessionWithPresets(options: StartWithPresetsOptions): Promise<SandboxSession>;
export declare class UnkernelBackend implements SandboxBackend {
    run(options: SandboxOptions): Promise<number>;
}
