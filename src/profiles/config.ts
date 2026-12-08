import { readFile } from "node:fs/promises";
import { parseForwardSpec } from "../backend/forward.js";
import { parseCpuCount, parseMemoryMiB } from "../backend/session.js";
import type { DistroName, NetworkMode } from "../backend/types.js";
import { resolvePresets } from "../presets/index.js";

export interface ProjectProfile {
  distro?: DistroName;
  cpus?: number;
  memoryMiB?: number;
  netMode?: NetworkMode;
  mount?: string | false;
  presets?: string[];
  forwards?: string[];
  command?: string[];
  useCache?: boolean;
  rebuildCache?: boolean;
}

export interface ProjectProfiles {
  version: 1;
  profiles: Record<string, ProjectProfile>;
}

function object(value: unknown, where: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${where} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function fields(value: Record<string, unknown>, allowed: readonly string[], where: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new Error(`${where} has unknown field ${JSON.stringify(key)}.`);
  }
}

function strings(value: unknown, where: string): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || !entry.trim())) {
    throw new Error(`${where} must be an array of nonempty strings.`);
  }
  return value;
}

function profile(value: unknown, where: string): ProjectProfile {
  const raw = object(value, where);
  fields(raw, ["distro", "cpus", "memoryMiB", "netMode", "mount", "presets", "forwards", "command", "useCache", "rebuildCache"], where);
  const result: ProjectProfile = {};
  if (raw.distro !== undefined) {
    if (raw.distro !== "alpine" && raw.distro !== "debian") throw new Error(`${where}.distro must be alpine or debian.`);
    result.distro = raw.distro;
  }
  if (raw.cpus !== undefined) {
    if (typeof raw.cpus !== "number") throw new Error(`${where}.cpus must be a number.`);
    result.cpus = parseCpuCount(raw.cpus);
  }
  if (raw.memoryMiB !== undefined) {
    if (typeof raw.memoryMiB !== "number" || !Number.isInteger(raw.memoryMiB)) throw new Error(`${where}.memoryMiB must be an integer.`);
    result.memoryMiB = parseMemoryMiB(raw.memoryMiB);
  }
  if (raw.netMode !== undefined) {
    if (raw.netMode !== "none" && raw.netMode !== "local" && raw.netMode !== "full") throw new Error(`${where}.netMode must be none, local, or full.`);
    result.netMode = raw.netMode;
  }
  if (raw.mount !== undefined) {
    if (raw.mount !== false && (typeof raw.mount !== "string" || raw.mount.length === 0)) throw new Error(`${where}.mount must be false or a nonempty path.`);
    result.mount = raw.mount;
  }
  if (raw.presets !== undefined) {
    result.presets = strings(raw.presets, `${where}.presets`);
    resolvePresets(result.presets);
  }
  if (raw.forwards !== undefined) {
    result.forwards = strings(raw.forwards, `${where}.forwards`);
    result.forwards.forEach(parseForwardSpec);
  }
  if (raw.command !== undefined) {
    if (!Array.isArray(raw.command) || raw.command.length === 0 ||
        typeof raw.command[0] !== "string" || !raw.command[0].trim() ||
        raw.command.some((entry) => typeof entry !== "string")) {
      throw new Error(`${where}.command must be a nonempty array of strings with a command name.`);
    }
    result.command = raw.command;
  }
  for (const key of ["useCache", "rebuildCache"] as const) {
    if (raw[key] !== undefined) {
      if (typeof raw[key] !== "boolean") throw new Error(`${where}.${key} must be a boolean.`);
      result[key] = raw[key];
    }
  }
  return result;
}

export function parseProjectProfiles(text: string): ProjectProfiles {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new Error("Project profile configuration is not valid JSON.");
  }
  const raw = object(parsed, "Project configuration");
  fields(raw, ["version", "profiles"], "Project configuration");
  if (raw.version !== 1) throw new Error("Project configuration version must be 1.");
  const profiles = object(raw.profiles, "Project configuration profiles");
  return {
    version: 1,
    profiles: Object.fromEntries(Object.entries(profiles).map(([name, value]) => {
      if (!name.trim()) throw new Error("Profile names must not be empty.");
      return [name, profile(value, `Profile ${JSON.stringify(name)}`)];
    })),
  };
}

export async function loadProjectProfiles(file: string): Promise<ProjectProfiles> {
  return parseProjectProfiles(await readFile(file, "utf8"));
}
