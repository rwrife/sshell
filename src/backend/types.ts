import type { OverlayFs } from "../fs/overlay-fs.js";
import type { ForwardSpec } from "./forward.js";

export type DistroName = "alpine" | "debian";

export interface SandboxOptions {
  distro: DistroName;
  enableNet: boolean;
  fs: OverlayFs;
  command?: string[];
  forwards?: ForwardSpec[];
}

export interface SandboxBackend {
  /** Boot the sandbox, run the shell/command, and return the guest exit code. */
  run(options: SandboxOptions): Promise<number>;
}
