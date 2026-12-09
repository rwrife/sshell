import type { DistroName, NetworkMode } from "../backend/types.js";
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
export declare function parseProjectProfiles(text: string): ProjectProfiles;
export declare function loadProjectProfiles(file: string): Promise<ProjectProfiles>;
