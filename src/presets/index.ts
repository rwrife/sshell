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

// The guest Alpine image ships with only the `main` repository enabled, but
// packages such as npm, ripgrep, and github-cli live in `community`.
const ENABLE_ALPINE_COMMUNITY =
  "grep -q '/community$' /etc/apk/repositories || " +
  "sed -n 's#/main$#/community#p' /etc/apk/repositories >> /etc/apk/repositories;";

function distroPkgCmd(alpinePkgs: string, debianPkgs: string): string {
  return [
    "if command -v apk >/dev/null 2>&1; then",
    `  ${ENABLE_ALPINE_COMMUNITY}`,
    `  apk add --no-cache ${alpinePkgs};`,
    "elif command -v apt-get >/dev/null 2>&1; then",
    "  export DEBIAN_FRONTEND=noninteractive;",
    "  apt-get update -qq &&",
    `  apt-get install -y -qq --no-install-recommends ${debianPkgs};`,
    "fi",
  ].join(" ");
}

const BASE_GIT_CURL_STEP: PresetSetupStep = {
  label: "Installing git, curl, and CA certificates",
  user: "root",
  command: distroPkgCmd(
    "git curl ca-certificates",
    "git curl ca-certificates",
  ),
};

const NODE_BOOTSTRAP_STEP: PresetSetupStep = {
  label: "Bootstrapping Node.js runtime",
  user: "user",
  command: 'mkdir -p "$HOME/.local/bin" && node --version >/dev/null',
  timeoutMs: 180_000,
};

function npmGlobalInstallCmd(pkgSpec: string, binName: string): string {
  // Install the global package and symlink its bin entries into ~/.local/bin
  // so they are always immediately on PATH. The final check makes the step
  // fail (and therefore never be cached) unless the CLI actually runs.
  return [
    'mkdir -p "$HOME/.local/bin" &&',
    "node --version >/dev/null &&",
    `npm install -g --no-fund --no-audit ${pkgSpec} &&`,
    'BIN_DIR="$(npm prefix -g)/bin" &&',
    'ln -sf "$BIN_DIR"/* "$HOME/.local/bin/" &&',
    `${binName} --version >/dev/null`,
  ].join(" ");
}

export const LAUNCH_PRESETS: readonly LaunchPreset[] = [
  {
    name: "claude",
    aliases: ["claude-code", "anthropic"],
    title: "Claude Code",
    description: "Anthropic Claude Code CLI with git & ANTHROPIC_API_KEY forwarding",
    defaultDistro: "alpine",
    defaultNetMode: "full",
    forwardEnv: ["ANTHROPIC_API_KEY", "CLAUDE_API_KEY", "ANTHROPIC_BASE_URL"],
    setupSteps: [
      BASE_GIT_CURL_STEP,
      {
        label: "Auto-installing Claude Code CLI",
        user: "user",
        command: "claude --version",
        timeoutMs: 180_000,
      },
    ],
    readyHint: "Run `claude` inside /work (edits stay in CoW memory until exit).",
  },
  {
    name: "codex",
    aliases: ["openai-codex", "openai"],
    title: "OpenAI Codex CLI",
    description: "OpenAI Codex coding agent (@openai/codex) with git & OPENAI_API_KEY forwarding",
    defaultDistro: "debian",
    defaultNetMode: "full",
    forwardEnv: ["OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENAI_ORG_ID"],
    setupSteps: [
      BASE_GIT_CURL_STEP,
      NODE_BOOTSTRAP_STEP,
      {
        label: "Auto-installing @openai/codex",
        user: "user",
        command: npmGlobalInstallCmd("@openai/codex", "codex"),
        timeoutMs: 240_000,
      },
    ],
    readyHint: "Run `codex` inside /work (edits stay in CoW memory until exit).",
  },
  {
    name: "copilot",
    aliases: ["github-copilot", "gh-copilot", "gh"],
    title: "GitHub Copilot & GitHub CLI",
    description: "GitHub CLI (gh) + GitHub Copilot CLI (@github/copilot) with GITHUB_TOKEN forwarding",
    defaultDistro: "debian",
    defaultNetMode: "full",
    forwardEnv: ["GITHUB_TOKEN", "GH_TOKEN"],
    setupSteps: [
      BASE_GIT_CURL_STEP,
      NODE_BOOTSTRAP_STEP,
      {
        label: "Installing GitHub CLI (gh)",
        user: "root",
        command: distroPkgCmd("github-cli", "gh"),
      },
      {
        label: "Auto-installing @github/copilot",
        user: "user",
        command: npmGlobalInstallCmd("@github/copilot", "copilot"),
        timeoutMs: 240_000,
      },
    ],
    readyHint: "Run `copilot` or `gh` inside /work (edits stay in CoW memory until exit).",
  },
  {
    name: "antigravity",
    aliases: ["agy", "google-antigravity", "gemini", "gemini-cli"],
    title: "Google Antigravity / Gemini CLI",
    description: "Google Gemini CLI (@google/gemini-cli) with git & GEMINI_API_KEY forwarding",
    defaultDistro: "debian",
    defaultNetMode: "full",
    forwardEnv: [
      "GEMINI_API_KEY",
      "GOOGLE_API_KEY",
      "GOOGLE_CLOUD_PROJECT",
      "GOOGLE_CLOUD_LOCATION",
    ],
    setupSteps: [
      BASE_GIT_CURL_STEP,
      NODE_BOOTSTRAP_STEP,
      {
        label: "Auto-installing @google/gemini-cli",
        user: "user",
        command: npmGlobalInstallCmd("@google/gemini-cli", "gemini"),
        timeoutMs: 240_000,
      },
    ],
    readyHint: "Run `gemini` inside /work (or connect Antigravity via `sshell mcp --attach`).",
  },
  {
    name: "opencode",
    aliases: ["open-code"],
    title: "OpenCode CLI",
    description: "OpenCode terminal AI coding agent with multi-provider API key forwarding",
    defaultDistro: "alpine",
    defaultNetMode: "full",
    forwardEnv: [
      "ANTHROPIC_API_KEY",
      "OPENAI_API_KEY",
      "GEMINI_API_KEY",
      "OPENROUTER_API_KEY",
    ],
    setupSteps: [
      BASE_GIT_CURL_STEP,
      {
        label: "Installing OpenCode runtime libraries",
        user: "root",
        command: distroPkgCmd("libstdc++ libgcc", "libstdc++6"),
      },
      {
        label: "Auto-installing OpenCode CLI",
        user: "user",
        command: "opencode --version",
        timeoutMs: 180_000,
      },
    ],
    readyHint: "Run `opencode` inside /work.",
  },
  {
    name: "powershell",
    aliases: ["pwsh", "ps"],
    title: "PowerShell 7 (pwsh)",
    description: "Microsoft PowerShell 7 for Linux (arm64) — launches straight into pwsh",
    defaultDistro: "debian",
    defaultNetMode: "full",
    forwardEnv: [],
    setupSteps: [
      {
        label: "Installing PowerShell 7 runtime dependencies",
        user: "root",
        command: [
          "if command -v apt-get >/dev/null 2>&1; then",
          "  export DEBIAN_FRONTEND=noninteractive;",
          "  apt-get update -qq &&",
          "  apt-get install -y -qq --no-install-recommends ca-certificates curl tar gzip &&",
          "  (apt-get install -y -qq --no-install-recommends libicu76 libssl3t64 2>/dev/null || apt-get install -y -qq --no-install-recommends libicu72 libssl3 2>/dev/null || true);",
          "elif command -v apk >/dev/null 2>&1; then",
          "  apk add --no-cache ca-certificates curl tar gzip icu-libs libssl3 libstdc++ libgcc;",
          "fi",
        ].join(" "),
        timeoutMs: 180_000,
      },
      {
        label: "Downloading & installing PowerShell 7 (linux-arm64)",
        user: "root",
        command: [
          "if ! command -v pwsh >/dev/null 2>&1; then",
          '  PWSH_VER="${SSHELL_PWSH_VERSION:-7.5.0}";',
          '  mkdir -p /opt/microsoft/powershell/7 &&',
          '  curl -fsSL "https://github.com/PowerShell/PowerShell/releases/download/v${PWSH_VER}/powershell-${PWSH_VER}-linux-arm64.tar.gz" | tar -xz -C /opt/microsoft/powershell/7 &&',
          "  chmod +x /opt/microsoft/powershell/7/pwsh &&",
          "  ln -sf /opt/microsoft/powershell/7/pwsh /usr/local/bin/pwsh;",
          "fi",
        ].join(" "),
        timeoutMs: 240_000,
      },
    ],
    defaultCommand: ["pwsh", "-NoLogo"],
    readyHint: "PowerShell 7 (pwsh) ready inside /work.",
  },
  {
    name: "node",
    aliases: ["nodejs", "js", "ts", "typescript"],
    title: "Node.js & npm",
    description: "Node.js, npm, git, and curl on lightweight Alpine Linux",
    defaultDistro: "alpine",
    defaultNetMode: "full",
    forwardEnv: ["NPM_TOKEN"],
    setupSteps: [
      {
        label: "Installing Node.js, npm, git, and curl",
        user: "root",
        command: distroPkgCmd(
          "nodejs npm git curl ca-certificates",
          "nodejs npm git curl ca-certificates",
        ),
        timeoutMs: 180_000,
      },
    ],
    readyHint: "Node.js & npm ready inside /work.",
  },
  {
    name: "python",
    aliases: ["py", "python3", "uv"],
    title: "Python 3 & uv",
    description: "Python 3, pip, git, and uv on lightweight Alpine Linux",
    defaultDistro: "alpine",
    defaultNetMode: "full",
    forwardEnv: [],
    setupSteps: [
      {
        label: "Installing Python 3, pip, git, and curl",
        user: "root",
        command: distroPkgCmd(
          "python3 py3-pip git curl ca-certificates",
          "python3 python3-pip git curl ca-certificates",
        ),
        timeoutMs: 180_000,
      },
    ],
    readyHint: "Python 3 (`python3`, `pip`, `uv`) ready inside /work.",
  },
  {
    name: "dev",
    aliases: ["devtools", "tools"],
    title: "Developer Toolkit",
    description: "git, curl, jq, ripgrep, vim, nano, python3, and nodejs on Alpine",
    defaultDistro: "alpine",
    defaultNetMode: "full",
    forwardEnv: [],
    setupSteps: [
      {
        label: "Installing developer tools (git, curl, jq, ripgrep, vim, python3, nodejs)",
        user: "root",
        command: distroPkgCmd(
          "git curl ca-certificates jq ripgrep vim nano python3 nodejs npm",
          "git curl ca-certificates jq ripgrep vim nano python3 nodejs npm",
        ),
        timeoutMs: 180_000,
      },
    ],
    readyHint: "Developer toolkit ready inside /work.",
  },
];

const NET_RANK: Record<NetworkMode, number> = {
  none: 0,
  local: 1,
  full: 2,
};

/**
 * Resolve a single preset by canonical name or alias (case-insensitive).
 */
export function findPreset(nameOrAlias: string): LaunchPreset | undefined {
  const key = nameOrAlias.trim().toLowerCase();
  return LAUNCH_PRESETS.find(
    (p) => p.name === key || p.aliases.includes(key),
  );
}

/**
 * Resolve one or more preset names (deduplicated, preserving order).
 * Throws an informative Error listing valid preset names if any are unknown.
 */
export function resolvePresets(names: readonly string[]): LaunchPreset[] {
  const out: LaunchPreset[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    for (const part of raw.split(",")) {
      const token = part.trim();
      if (!token) continue;
      const preset = findPreset(token);
      if (!preset) {
        const available = LAUNCH_PRESETS.map((p) => p.name).join(", ");
        throw new Error(
          `Unknown --preset ${JSON.stringify(token)}. Available presets: ${available}`,
        );
      }
      if (!seen.has(preset.name)) {
        seen.add(preset.name);
        out.push(preset);
      }
    }
  }
  return out;
}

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
export function mergePresetConfigs(
  presets: readonly LaunchPreset[],
  hostEnv: NodeJS.ProcessEnv = process.env,
): MergedPresetConfig {
  let recommendedDistro: DistroName = "alpine";
  let recommendedNetMode: NetworkMode = "none";
  const forwardedEnv: Record<string, string> = {};
  let defaultCommand: string[] | undefined;

  for (const p of presets) {
    if (p.defaultDistro === "debian") {
      recommendedDistro = "debian";
    }
    if (NET_RANK[p.defaultNetMode] > NET_RANK[recommendedNetMode]) {
      recommendedNetMode = p.defaultNetMode;
    }
    for (const envName of p.forwardEnv) {
      const val = hostEnv[envName];
      if (val !== undefined && val !== "") {
        forwardedEnv[envName] = val;
      }
    }
    if (p.defaultCommand) {
      defaultCommand = p.defaultCommand;
    }
  }

  return {
    presets: [...presets],
    recommendedDistro,
    recommendedNetMode,
    forwardedEnv,
    defaultCommand,
  };
}

/**
 * Execute all setup commands for the selected presets inside a booted
 * SandboxSession, logging concise progress to `log`.
 */
export async function applyPresetsToSession(
  session: SandboxSession,
  presets: readonly LaunchPreset[],
  options: {
    env?: Record<string, string>;
    log?: (msg: string) => void;
  } = {},
): Promise<void> {
  const log = options.log ?? ((msg: string) => process.stderr.write(`${msg}\n`));

  for (const preset of presets) {
    for (const step of preset.setupSteps) {
      log(`[preset:${preset.name}] ${step.label}...`);
      const res = await session.exec("/bin/sh", ["-c", step.command], {
        user: step.user ?? "user",
        env: options.env,
        timeout: step.timeoutMs ?? 120_000,
      });
      if ((res.exitCode ?? 1) !== 0) {
        const detail = (res.stderr || res.stdout || "").trim();
        throw new Error(
          `Preset "${preset.name}" failed during "${step.label}" (exit ${res.exitCode})${detail ? `:\n${detail}` : ""}`,
        );
      }
    }
    log(`[preset:${preset.name}] ${preset.readyHint}`);
  }
}

/**
 * Format a readable table of all built-in presets for `sshell presets`.
 */
export function formatPresetsList(): string {
  const lines: string[] = [
    "Available premade launch presets (use with `sshell --preset <name>`):",
    "",
  ];
  for (const p of LAUNCH_PRESETS) {
    const aliasText = p.aliases.length > 0 ? ` (aliases: ${p.aliases.join(", ")})` : "";
    const envText = p.forwardEnv.length > 0 ? `  env: ${p.forwardEnv.join(", ")}` : "";
    lines.push(
      `  ${p.name.padEnd(13)} ${p.title}${aliasText}`,
    );
    lines.push(
      `                ${p.description}`,
    );
    lines.push(
      `                defaults: distro=${p.defaultDistro}, net=${p.defaultNetMode}${envText}`,
    );
  }
  lines.push(
    "",
    "Examples:",
    "  sshell --preset claude",
    "  sshell --preset codex --mount ./my-repo",
    "  sshell --preset copilot",
    "  sshell --preset antigravity",
    "  sshell --preset powershell",
    "  sshell --preset node,python",
  );
  return `${lines.join("\n")}\n`;
}
