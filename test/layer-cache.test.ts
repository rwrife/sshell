import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { startSessionWithPresets } from "../src/backend/unkernel.js";
import { parseCliArgs } from "../src/cli.js";
import { OverlayFs } from "../src/fs/overlay-fs.js";
import { resolvePresets, type LaunchPreset } from "../src/presets/index.js";
import {
  clearLayerCache,
  formatLayerCacheList,
  listCachedLayers,
  planPresetLayers,
  resolveOrBuildPresetLayer,
} from "../src/presets/layer-cache.js";

describe("distro-aware layer planning & cache CLI flags", () => {
  it("produces distinct layer IDs and directories per distro (alpine vs debian)", () => {
    const claude = resolvePresets(["claude"]);
    const cacheDir = "/tmp/sshell-test-cache";

    const alpineLayers = planPresetLayers("alpine", claude, { cacheDir });
    const debianLayers = planPresetLayers("debian", claude, { cacheDir });

    expect(alpineLayers.length).toBe(2);
    expect(debianLayers.length).toBe(2);

    // Every layer ID and path must differ between distros
    for (let i = 0; i < alpineLayers.length; i++) {
      expect(alpineLayers[i].id).not.toBe(debianLayers[i].id);
      expect(alpineLayers[i].distro).toBe("alpine");
      expect(debianLayers[i].distro).toBe("debian");
      expect(alpineLayers[i].imagePath).toContain(`${path.sep}alpine${path.sep}`);
      expect(debianLayers[i].imagePath).toContain(`${path.sep}debian${path.sep}`);
    }

    // Upgrading unkernelVersion must also invalidate layer IDs
    const nextVerLayers = planPresetLayers("alpine", claude, {
      cacheDir,
      unkernelVersion: "9.9.9-test",
    });
    expect(nextVerLayers[0].id).not.toBe(alpineLayers[0].id);
  });

  it("shares common base layers across presets on the same distro and deduplicates combined presets", () => {
    const cacheDir = "/tmp/sshell-test-cache";

    // On Debian, codex, antigravity, and copilot share BOTH Layer 1 (git/curl) and Layer 2 (Node bootstrap)
    const codexLayers = planPresetLayers("debian", resolvePresets(["codex"]), {
      cacheDir,
    });
    const agyLayers = planPresetLayers(
      "debian",
      resolvePresets(["antigravity"]),
      { cacheDir },
    );
    const copilotLayers = planPresetLayers(
      "debian",
      resolvePresets(["copilot"]),
      { cacheDir },
    );

    expect(codexLayers[0].id).toBe(agyLayers[0].id);
    expect(codexLayers[0].id).toBe(copilotLayers[0].id);
    expect(codexLayers[1].id).toBe(agyLayers[1].id);
    expect(codexLayers[1].id).toBe(copilotLayers[1].id);
    // Leaf layers diverge per CLI package
    expect(codexLayers[2].id).not.toBe(agyLayers[2].id);

    // Combining claude + opencode on Alpine deduplicates shared Layer 1 (git/curl)
    // and chains opencode directly on top of claude's leaf layer!
    const claudeOnly = planPresetLayers("alpine", resolvePresets(["claude"]), {
      cacheDir,
    });
    const combined = planPresetLayers(
      "alpine",
      resolvePresets(["claude", "opencode"]),
      { cacheDir },
    );
    expect(combined.length).toBe(4); // git/curl + claude + opencode libs + opencode (not 5!)
    expect(combined[0].id).toBe(claudeOnly[0].id);
    expect(combined[1].id).toBe(claudeOnly[1].id);
    expect(combined[2].parentId).toBe(claudeOnly[1].id);
  });

  it("parses --no-cache, --rebuild-cache, and `sshell cache` subcommands", () => {
    const noCache = parseCliArgs(["--preset", "claude", "--no-cache"]);
    expect(noCache.useCache).toBe(false);
    expect(noCache.rebuildCache).toBe(false);

    const rebuild = parseCliArgs(["--preset", "claude", "--rebuild-cache"]);
    expect(rebuild.useCache).toBe(true);
    expect(rebuild.rebuildCache).toBe(true);

    const refresh = parseCliArgs(["--preset", "claude", "--refresh-cache"]);
    expect(refresh.rebuildCache).toBe(true);

    const listAll = parseCliArgs(["cache"]);
    expect(listAll.mode).toBe("cache");
    expect(listAll.cacheAction).toBe("list");
    expect(listAll.explicitDistro).toBe(false);

    const clearDebian = parseCliArgs(["cache", "clear", "--distro", "debian"]);
    expect(clearDebian.mode).toBe("cache");
    expect(clearDebian.cacheAction).toBe("clear");
    expect(clearDebian.explicitDistro).toBe(true);
    expect(clearDebian.distro).toBe("debian");
  });
});

describe("live VM layer caching, concurrent CoW reuse, and distro-scoped clearing", () => {
  it(
    "builds cached ext4 layers once, shares them concurrently across VMs read-only, chains incremental layers, and clears per distro",
    async () => {
      const tmpRoot = await fsp.mkdtemp(
        path.join(os.tmpdir(), "sshell-layer-cache-test-"),
      );
      const cacheDir = path.join(tmpRoot, "layers");
      const hostWorkdir = path.join(tmpRoot, "work");
      await fsp.mkdir(hostWorkdir, { recursive: true });
      await fsp.writeFile(path.join(hostWorkdir, "keep.txt"), "host-data\n");

      const basePreset: LaunchPreset = {
        name: "test-base",
        aliases: [],
        title: "Test Base",
        description: "Offline base layer test",
        defaultDistro: "alpine",
        defaultNetMode: "none",
        forwardEnv: [],
        setupSteps: [
          {
            label: "Install base system tool",
            user: "root",
            command:
              'printf "#!/bin/sh\\necho base-v1\\n" > /usr/local/bin/cached-base-tool && chmod +x /usr/local/bin/cached-base-tool',
          },
          {
            label: "Install user local tool",
            user: "user",
            command:
              'mkdir -p "$HOME/.local/bin" && printf "#!/bin/sh\\necho user-v1\\n" > "$HOME/.local/bin/user-cached-tool" && chmod +x "$HOME/.local/bin/user-cached-tool"',
          },
        ],
        readyHint: "Base ready.",
      };

      const childPreset: LaunchPreset = {
        name: "test-child",
        aliases: [],
        title: "Test Child",
        description: "Offline child layer test",
        defaultDistro: "alpine",
        defaultNetMode: "none",
        forwardEnv: [],
        setupSteps: [
          {
            label: "Install child tool",
            user: "root",
            command:
              'printf "#!/bin/sh\\necho child-v1\\n" > /usr/local/bin/cached-child-tool && chmod +x /usr/local/bin/cached-child-tool',
          },
        ],
        readyHint: "Child ready.",
      };

      const t0 = Date.now();
      const mark = (label: string) => console.error(`[timing] ${label}: ${Date.now() - t0}ms`);
      try {
        const logs: string[] = [];

        // 1. Cold build: builds both layers from scratch
        const first = await resolveOrBuildPresetLayer({
          distro: "alpine",
          presets: [basePreset],
          netMode: "none",
          cacheDir,
          log: (m) => { logs.push(m); console.error(`[timing] +${Date.now() - t0}ms ${m}`); },
        });
        expect(first).toBeDefined();
        expect(first!.cachedCount).toBe(0);
        expect(first!.builtCount).toBe(2);
        mark("cold build 2 layers");

        // 2. Warm cache hit: reuses both layers without booting a builder VM
        const second = await resolveOrBuildPresetLayer({
          distro: "alpine",
          presets: [basePreset],
          netMode: "none",
          cacheDir,
          log: (m) => logs.push(m),
        });
        expect(second).toBeDefined();
        expect(second!.cachedCount).toBe(2);
        expect(second!.builtCount).toBe(0);
        expect(second!.layerPath).toBe(first!.layerPath);
        mark("warm hit");

        // 3. Concurrent sessions share the exact same cached layer read-only (CowDisk)
        const overlay1 = new OverlayFs(hostWorkdir);
        const overlay2 = new OverlayFs(hostWorkdir);
        const [s1, s2] = await Promise.all([
          startSessionWithPresets({
            distro: "alpine",
            netMode: "none",
            fs: overlay1,
            presets: [basePreset],
            cacheDir,
            log: () => {},
          }),
          startSessionWithPresets({
            distro: "alpine",
            netMode: "none",
            fs: overlay2,
            presets: [basePreset],
            cacheDir,
            log: () => {},
          }),
        ]);

        mark("2 concurrent sessions started");
        try {
          const [b1, u1, b2, u2] = await Promise.all([
            s1.exec("/usr/local/bin/cached-base-tool"),
            s1.exec("/bin/sh", ["-c", "$HOME/.local/bin/user-cached-tool"]),
            s2.exec("/usr/local/bin/cached-base-tool"),
            s2.exec("/bin/sh", ["-c", "$HOME/.local/bin/user-cached-tool"]),
          ]);
          expect(b1.stdout.trim()).toBe("base-v1");
          expect(u1.stdout.trim()).toBe("user-v1");
          expect(b2.stdout.trim()).toBe("base-v1");
          expect(u2.stdout.trim()).toBe("user-v1");

          // Mutate rootfs inside s1 — must NOT leak to s2 or persist to cached layer
          await s1.exec(
            "/bin/sh",
            [
              "-c",
              'echo mutated > /usr/local/bin/cached-base-tool && echo ephemeral > /usr/local/bin/only-in-s1',
            ],
            { user: "root" },
          );
          const s2Check = await s2.exec("/bin/sh", [
            "-c",
            "/usr/local/bin/cached-base-tool && test ! -e /usr/local/bin/only-in-s1",
          ]);
          expect(s2Check.exitCode).toBe(0);
          expect(s2Check.stdout.trim()).toBe("base-v1");

          // Neither overlay was dirtied during preset layer build
          expect(await overlay1.collectChanges()).toEqual([]);
          expect(await overlay2.collectChanges()).toEqual([]);
        } finally {
          await Promise.all([s1.stop(), s2.stop()]);
          mark("concurrent sessions checked+stopped");
        }

        // 4. Incremental chaining: basePreset + childPreset reuses 2 cached layers and builds only 1
        const chained = await resolveOrBuildPresetLayer({
          distro: "alpine",
          presets: [basePreset, childPreset],
          netMode: "none",
          cacheDir,
          log: (m) => console.error(`[timing] +${Date.now() - t0}ms ${m}`),
        });
        expect(chained).toBeDefined();
        expect(chained!.cachedCount).toBe(2);
        expect(chained!.builtCount).toBe(1);
        // Cloned layers must stay sparse (~MiBs allocated of a 4 GiB image), not full copies.
        const leafStat = await fsp.stat(chained!.layerPath);
        if (typeof leafStat.blocks === "number") {
          expect(leafStat.blocks * 512).toBeLessThan(256 * 1024 * 1024);
        }
        mark("chained build 1 layer");

        // Verify a fresh session booted from the chained layer has BOTH base & child tools
        // AND none of s1's ephemeral mutations
        const s3 = await startSessionWithPresets({
          distro: "alpine",
          netMode: "none",
          presets: [basePreset, childPreset],
          cacheDir,
          log: () => {},
        });
        try {
          const check = await s3.exec("/bin/sh", [
            "-c",
            "/usr/local/bin/cached-base-tool && /usr/local/bin/cached-child-tool && test ! -e /usr/local/bin/only-in-s1",
          ]);
          expect(check.exitCode).toBe(0);
          expect(check.stdout.trim()).toBe("base-v1\nchild-v1");
        } finally {
          await s3.stop();
          mark("s3 session");
        }

        // 5. Distro-scoped listing & clearing (seed a Debian dummy layer alongside Alpine)
        const alpineListed = await listCachedLayers({
          cacheDir,
          distro: "alpine",
        });
        expect(alpineListed.length).toBe(3);

        const debianPlan = planPresetLayers("debian", [basePreset], {
          cacheDir,
        });
        await fsp.mkdir(path.dirname(debianPlan[0].imagePath), {
          recursive: true,
        });
        await fsp.writeFile(debianPlan[0].imagePath, Buffer.alloc(4096, 1));
        await fsp.writeFile(
          debianPlan[0].metaPath,
          JSON.stringify({
            schema: 1,
            id: debianPlan[0].id,
            parentId: null,
            distro: "debian",
            unkernelVersion: debianPlan[0].unkernelVersion,
            presetName: basePreset.name,
            label: basePreset.setupSteps[0].label,
            user: "root",
            command: basePreset.setupSteps[0].command,
            createdAt: new Date().toISOString(),
          }),
        );

        const allLayers = await listCachedLayers({ cacheDir });
        expect(allLayers.length).toBe(4);
        const formatted = formatLayerCacheList(allLayers, cacheDir);
        expect(formatted).toContain("[alpine]");
        expect(formatted).toContain("[debian]");

        // Clearing ONLY debian leaves alpine layers intact
        const clearedDebian = await clearLayerCache({
          cacheDir,
          distro: "debian",
        });
        expect(clearedDebian.removedLayers).toBe(1);
        expect((await listCachedLayers({ cacheDir, distro: "debian" })).length).toBe(0);
        expect((await listCachedLayers({ cacheDir, distro: "alpine" })).length).toBe(3);

        // Clearing all removes remaining alpine layers
        const clearedAll = await clearLayerCache({ cacheDir });
        expect(clearedAll.removedLayers).toBe(3);
        expect((await listCachedLayers({ cacheDir })).length).toBe(0);
      } finally {
        await fsp.rm(tmpRoot, { recursive: true, force: true });
      }
    },
    60_000,
  );
});
