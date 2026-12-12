import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SandboxSession } from "../src/backend/session.js";
import type { SandboxOptions } from "../src/backend/types.js";
import { parseCliArgs, runCli } from "../src/cli.js";
import { OverlayFs } from "../src/fs/overlay-fs.js";
import {
  applyPresetsToSession,
  findPreset,
  formatPresetsList,
  LAUNCH_PRESETS,
  mergePresetConfigs,
  resolvePresets,
  type LaunchPreset,
} from "../src/presets/index.js";

describe("premade launch presets", () => {
  it("resolves all built-in presets and aliases", () => {
    expect(findPreset("claude")?.name).toBe("claude");
    expect(findPreset("claude-code")?.name).toBe("claude");
    expect(findPreset("codex")?.name).toBe("codex");
    expect(findPreset("openai-codex")?.name).toBe("codex");
    expect(findPreset("copilot")?.name).toBe("copilot");
    expect(findPreset("gh-copilot")?.name).toBe("copilot");
    expect(findPreset("antigravity")?.name).toBe("antigravity");
    expect(findPreset("agy")?.name).toBe("antigravity");
    expect(findPreset("gemini")?.name).toBe("antigravity");
    expect(findPreset("opencode")?.name).toBe("opencode");
    expect(findPreset("powershell")?.name).toBe("powershell");
    expect(findPreset("pwsh")?.name).toBe("powershell");
    expect(findPreset("node")?.name).toBe("node");
    expect(findPreset("python")?.name).toBe("python");
    expect(findPreset("dev")?.name).toBe("dev");

    expect(() => resolvePresets(["does-not-exist"])).toThrow(
      /Unknown --preset/,
    );
  });

  it("merges multiple presets, escalates distro/net, and only forwards allowlisted env vars", () => {
    const resolved = resolvePresets(["claude,codex", "claude"]);
    expect(resolved.map((p) => p.name)).toEqual(["claude", "codex"]);

    const merged = mergePresetConfigs(resolved, {
      ANTHROPIC_API_KEY: "sk-ant-test",
      OPENAI_API_KEY: "sk-openai-test",
      AWS_SECRET_ACCESS_KEY: "MUST-NOT-LEAK",
    });

    expect(merged.recommendedDistro).toBe("debian");
    expect(merged.recommendedNetMode).toBe("full");
    expect(merged.forwardedEnv).toEqual({
      ANTHROPIC_API_KEY: "sk-ant-test",
      OPENAI_API_KEY: "sk-openai-test",
    });
    expect(merged.forwardedEnv.AWS_SECRET_ACCESS_KEY).toBeUndefined();
  });

  it("applies preset defaults in CLI parsing while letting explicit flags win", () => {
    const fakeEnv = {
      GEMINI_API_KEY: "gem-123",
      CUSTOM_HOST_VAR: "hello-host",
    };

    const opts = parseCliArgs(
      ["--preset", "antigravity", "--env", "CUSTOM_HOST_VAR", "--env", "FOO=bar"],
      "/tmp",
      fakeEnv,
    );
    expect(opts.distro).toBe("debian");
    expect(opts.netMode).toBe("full");
    expect(opts.env).toEqual({
      GEMINI_API_KEY: "gem-123",
      CUSTOM_HOST_VAR: "hello-host",
      FOO: "bar",
    });

    // Explicit --distro and --net=local override preset defaults
    const overridden = parseCliArgs(
      ["--preset", "codex", "--distro", "alpine", "--net=local"],
      "/tmp",
      fakeEnv,
    );
    expect(overridden.distro).toBe("alpine");
    expect(overridden.netMode).toBe("local");

    expect(parseCliArgs(["presets"]).mode).toBe("presets");
    expect(parseCliArgs(["--list-presets"]).mode).toBe("presets");
    expect(formatPresetsList()).toContain("antigravity");
    expect(formatPresetsList()).toContain("powershell");
    expect(LAUNCH_PRESETS.length).toBeGreaterThanOrEqual(9);
  });

  it("forwards only explicitly named host variables and errors when one is missing", () => {
    const secret = "must-not-appear-in-cli-error";
    expect(
      parseCliArgs(["--env", "API_TOKEN"], "/tmp", { API_TOKEN: secret }).env,
    ).toEqual({ API_TOKEN: secret });

    for (const hostEnv of [{}, { API_TOKEN: "" }]) {
      expect(() => parseCliArgs(["--env", "API_TOKEN"], "/tmp", hostEnv))
        .toThrow('Host environment variable "API_TOKEN" is not set or is empty');
    }
  });

  it("passes resolved presets and defaultCommand (e.g. pwsh) to SandboxBackend", async () => {
    let captured: SandboxOptions | undefined;
    const code = await runCli(["--preset", "pwsh", "--no-mount"], {
      backend: {
        async run(opts) {
          captured = opts;
          return 0;
        },
      },
    });

    expect(code).toBe(0);
    expect(captured?.distro).toBe("debian");
    expect(captured?.netMode).toBe("full");
    expect(captured?.fs).toBeUndefined();
    expect(captured?.presets?.map((p) => p.name)).toEqual(["powershell"]);
    expect(captured?.command).toEqual(["pwsh", "-NoLogo"]);
  });

  it(
    "fails npm-based agent installs (so they are never cached) unless the CLI is runnable",
    async () => {
      const codexInstall = findPreset("codex")!.setupSteps.find((s) =>
        s.command.includes("npm install -g"),
      )!;
      // Runs inside the Linux guest (not the host shell) so it behaves the same on Windows.
      const session = await SandboxSession.start({ distro: "alpine", netMode: "none" });
      try {
        // Fake node/npm: `npm prefix -g` prints /tmp/prefix; `npm install` creates
        // bin/codex only when MAKE_BIN is set.
        const fakes = await session.exec("/bin/sh", ["-c", [
          "mkdir -p /tmp/fake-bin /tmp/prefix/bin",
          "printf '#!/bin/sh\\nexit 0\\n' > /tmp/fake-bin/node",
          "printf '%s\\n' '#!/bin/sh' " +
            "'if [ \"$1\" = prefix ]; then echo /tmp/prefix; exit 0; fi' " +
            "'if [ -n \"$MAKE_BIN\" ]; then printf \"#!/bin/sh\\\\necho 1.0\\\\n\" > /tmp/prefix/bin/codex; chmod +x /tmp/prefix/bin/codex; fi' " +
            "> /tmp/fake-bin/npm",
          "chmod +x /tmp/fake-bin/node /tmp/fake-bin/npm",
        ].join(" && ")]);
        expect(fakes.exitCode).toBe(0);

        const run = async (makeBin: boolean) => {
          const home = makeBin ? "/tmp/home-ok" : "/tmp/home-broken";
          const res = await session.exec("/bin/sh", ["-c", codexInstall.command], {
            env: {
              HOME: home,
              PATH: `${home}/.local/bin:/tmp/fake-bin:/usr/bin:/bin`,
              ...(makeBin ? { MAKE_BIN: "1" } : {}),
            },
          });
          return res.exitCode;
        };

        expect(await run(false)).not.toBe(0);
        expect(await run(true)).toBe(0);
      } finally {
        await session.stop();
      }
    },
    30_000,
  );

  it(
    "enables the Alpine community repository before installing preset packages",
    async () => {
      const session = await SandboxSession.start({ distro: "alpine", netMode: "none" });
      try {
        const nodeStep = findPreset("node")!.setupSteps[0];
        // apk add fails offline; we only assert the repository list was fixed first.
        await session.exec("/bin/sh", ["-c", nodeStep.command], { user: "root" });
        const repos = await session.exec("/bin/cat", ["/etc/apk/repositories"]);
        expect(repos.stdout).toMatch(/\/community$/m);
      } finally {
        await session.stop();
      }
    },
    30_000,
  );

  it(
    "executes preset setup steps inside a live Alpine VM without polluting mounted /work",
    async () => {
      const hostDir = await fsp.mkdtemp(
        path.join(os.tmpdir(), "vesyx-preset-live-"),
      );
      const overlay = new OverlayFs(hostDir);
      const session = await SandboxSession.start({
        distro: "alpine",
        netMode: "none",
        fs: overlay,
      });

      try {
        const offlinePreset: LaunchPreset = {
          name: "test-tool",
          aliases: [],
          title: "Test Tool",
          description: "Offline test preset",
          defaultDistro: "alpine",
          defaultNetMode: "none",
          forwardEnv: ["TEST_TOKEN"],
          setupSteps: [
            {
              label: "Installing synthetic test CLI into ~/.local/bin",
              user: "user",
              command:
                'mkdir -p "$HOME/.local/bin" && printf "#!/bin/sh\\necho preset-ok:\\$TEST_TOKEN\\n" > "$HOME/.local/bin/mytool" && chmod +x "$HOME/.local/bin/mytool"',
            },
          ],
          readyHint: "mytool installed.",
        };

        const logs: string[] = [];
        await applyPresetsToSession(session, [offlinePreset], {
          env: { TEST_TOKEN: "xyz" },
          log: (m) => logs.push(m),
        });

        expect(logs.some((l) => l.includes("[preset:test-tool]"))).toBe(true);

        const verify = await session.exec("/bin/sh", ["-c", "mytool"], {
          env: { TEST_TOKEN: "xyz" },
        });
        expect(verify.exitCode).toBe(0);
        expect(verify.stdout.trim()).toBe("preset-ok:xyz");

        // Preset installation in ~/.local/bin must NOT leave dirty changes in /work
        expect(await overlay.collectChanges()).toEqual([]);
      } finally {
        await session.stop();
        await fsp.rm(hostDir, { recursive: true, force: true });
      }
    },
    30_000,
  );
});
