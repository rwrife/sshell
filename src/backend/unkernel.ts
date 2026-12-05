import fs from "node:fs";
import path from "node:path";
import sea from "node:sea";
import { fileURLToPath } from "node:url";
import {
  bundledKernelUrl,
  createKernel,
  defaultCacheDir,
  directBackend,
  fetchDistro,
  RELEASE_REPO,
  type FetchDistroOptions,
  type FetchDistroProgress,
  type KernelInstance,
  type KernelSource,
  type Mount,
} from "unkernel";
import unkernelPkg from "unkernel/package.json" with { type: "json" };
import { GUEST_WORK_DIR } from "../utils/paths.js";
import {
  getTerminalSize,
  isInteractiveTty,
  wirePtyToHost,
  wireSubprocessToHost,
} from "../utils/tty.js";
import type { SandboxBackend, SandboxOptions } from "./types.js";

function isSeaRuntime(): boolean {
  try {
    return sea.isSea();
  } catch {
    return false;
  }
}

function resolveKernelSource(): KernelSource | undefined {
  if (isSeaRuntime()) {
    return new Uint8Array(sea.getRawAsset("unkernel.wasm"));
  }

  // Normal ESM execution: bundledKernelUrl points to node_modules/unkernel/dist/unkernel.wasm
  try {
    const defaultPath = fileURLToPath(bundledKernelUrl);
    if (fs.existsSync(defaultPath)) {
      return undefined;
    }
  } catch {
    // Fall through to local node_modules resolution (e.g. bundled dist/bundle.cjs)
  }

  const candidate = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../node_modules/unkernel/dist/unkernel.wasm",
  );
  if (fs.existsSync(candidate)) {
    return candidate;
  }
  return undefined;
}

function isRunningFromUnkernelPackage(): boolean {
  if (isSeaRuntime()) return false;
  try {
    const pkgPath = fileURLToPath(new URL("../package.json", bundledKernelUrl));
    if (!fs.existsSync(pkgPath)) return false;
    const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
      name?: string;
    };
    return parsed.name === "unkernel";
  } catch {
    return false;
  }
}

function findCachedDistroImage(distro: string): string | undefined {
  try {
    const cacheRoot = defaultCacheDir();
    const versionDir = path.join(cacheRoot, `v${unkernelPkg.version}`);
    for (const ext of ["erofs", "ext4"]) {
      const candidate = path.join(versionDir, `${distro}.${ext}`);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  } catch {
    // Ignore cache directory lookup errors
  }
  return undefined;
}

function createDistroProgressHandler(): {
  onProgress: (p: FetchDistroProgress) => void;
  finish: () => void;
} {
  let printedDownload = false;
  let lastPct = -1;

  const onProgress = (p: FetchDistroProgress): void => {
    if (p.stage === "download" && p.loaded !== undefined) {
      printedDownload = true;
      if (p.total && p.total > 0) {
        const pct = Math.min(100, Math.floor((p.loaded / p.total) * 100));
        if (pct !== lastPct) {
          lastPct = pct;
          const mbLoaded = (p.loaded / (1024 * 1024)).toFixed(1);
          const mbTotal = (p.total / (1024 * 1024)).toFixed(1);
          process.stderr.write(
            `\rDownloading ${p.name} image... ${pct}% (${mbLoaded}/${mbTotal} MiB)`,
          );
        }
      }
    } else if (p.stage === "done" && printedDownload) {
      process.stderr.write("\r\x1b[2K");
      printedDownload = false;
    }
  };

  const finish = (): void => {
    if (printedDownload) {
      process.stderr.write("\n");
      printedDownload = false;
    }
  };

  return { onProgress, finish };
}

export class UnkernelBackend implements SandboxBackend {
  async run(options: SandboxOptions): Promise<number> {
    const progress = createDistroProgressHandler();
    const fetchOpts: FetchDistroOptions = {
      onProgress: progress.onProgress,
    };

    const standalone = !isRunningFromUnkernelPackage();
    let distroPath: string | undefined;

    // In SEA or bundled CJS, reuse any already-cached versioned distro image
    // before falling back to an explicit versioned release URL.
    if (standalone && !process.env.UNKERNEL_RELEASE_URL) {
      distroPath = findCachedDistroImage(options.distro);
    }

    if (!distroPath) {
      if (standalone && !process.env.UNKERNEL_RELEASE_URL) {
        fetchOpts.releaseUrl = `https://github.com/${RELEASE_REPO}/releases/download/v${unkernelPkg.version}/`;
        fetchOpts.local = false;
      }
      try {
        distroPath = await fetchDistro(options.distro, fetchOpts);
      } finally {
        progress.finish();
      }
    }

    const kernelSource = resolveKernelSource();
    const vm: KernelInstance = await createKernel({
      ...(kernelSource ? { kernel: kernelSource } : {}),
      distro: distroPath,
      // Offline by default: omit net unless --net is explicitly enabled
      ...(options.enableNet ? { net: directBackend() } : {}),
    });

    let workMount: Mount | undefined;
    try {
      workMount = await vm.mount(GUEST_WORK_DIR, options.fs);

      const interactive = isInteractiveTty();
      const { cols, rows } = getTerminalSize();
      const hasCommand = Boolean(options.command && options.command.length > 0);

      if (hasCommand && !interactive) {
        const [file, ...args] = options.command!;
        const sub = await vm.spawn(file, args, {
          pty: false,
          cwd: GUEST_WORK_DIR,
        });
        return await wireSubprocessToHost(sub);
      }

      const [file, ...args] = hasCommand ? options.command! : ["/bin/sh"];
      const pty = await vm.spawn(file, args, {
        pty: true,
        cwd: GUEST_WORK_DIR,
        cols,
        rows,
        term: process.env.TERM || "xterm-256color",
      });

      return await wirePtyToHost(pty);
    } finally {
      if (workMount?.mounted) {
        await workMount.unmount({ timeout: 2000 }).catch(() => {});
      }
      vm.stop({ code: 0, reason: "sshell session ended" });
      await vm.exited.catch(() => {});
    }
  }
}
