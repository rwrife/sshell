import type { SandboxSession } from "../backend/session.js";
import type { DistroName, NetworkMode } from "../backend/types.js";
export interface PresetSetupStep {
    label: string;
    command: string;
    user?: "root" | "user";
    timeoutMs?: number;
}
export interface LaunchPreset {
    /** Canonical preset name (e.g. "claude", "codex", "copilot", "antigravity", "powershell") */
    name: string;
    /** Accepted aliases (case-insensitive) */
    aliases: string[];
    /** Human-readable label */
    title: string;
    /** Concise summary displayed by `sshell presets` */
    description: string;
    /** Recommended Linux distro (applied unless user explicitly passes --distro) */
    defaultDistro: DistroName;
    /** Required network mode (applied unless user explicitly passes --net / --no-net) */
    defaultNetMode: NetworkMode;
    /** Specific host environment variables forwarded into the guest if set */
    forwardEnv: string[];
    /** Guest setup commands executed automatically before entering the interactive shell */
    setupSteps: PresetSetupStep[];
    /** Optional default interactive command when no explicit `-- <cmd...>` is given */
    defaultCommand?: string[];
    /** Short hint shown once setup finishes */
    readyHint: string;
}
export declare const LAUNCH_PRESETS: readonly LaunchPreset[];
/**
 * Resolve a single preset by canonical name or alias (case-insensitive).
 */
export declare function findPreset(nameOrAlias: string): LaunchPreset | undefined;
/**
 * Resolve one or more preset names (deduplicated, preserving order).
 * Throws an informative Error listing valid preset names if any are unknown.
 */
export declare function resolvePresets(names: readonly string[]): LaunchPreset[];
export interface MergedPresetConfig {
    presets: LaunchPreset[];
    recommendedDistro: DistroName;
    recommendedNetMode: NetworkMode;
    forwardedEnv: Record<string, string>;
    defaultCommand?: string[];
}
/**
 * Compute merged distro, network mode, forwarded host env vars, and default
 * command across one or more selected presets.
 */
export declare function mergePresetConfigs(presets: readonly LaunchPreset[], hostEnv?: NodeJS.ProcessEnv): MergedPresetConfig;
/**
 * Execute all setup commands for the selected presets inside a booted
 * SandboxSession, logging concise progress to `log`.
 */
export declare function applyPresetsToSession(session: SandboxSession, presets: readonly LaunchPreset[], options?: {
    env?: Record<string, string>;
    log?: (msg: string) => void;
}): Promise<void>;
/**
 * Format a readable table of all built-in presets for `sshell presets`.
 */
export declare function formatPresetsList(): string;
