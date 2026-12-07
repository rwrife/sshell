import { applyPresetsToSession, } from "../presets/index.js";
import { resolveOrBuildPresetLayer } from "../presets/layer-cache.js";
import { getTerminalSize, isInteractiveTty, wirePtyToHost, wireSubprocessToHost, } from "../utils/tty.js";
import { resolveNetworkMode, SandboxSession, } from "./session.js";
/**
 * Only allow non-secret build-configuration variables into cached layer builds
 * so user API keys (ANTHROPIC_API_KEY, OPENAI_API_KEY, GITHUB_TOKEN, etc.) are
 * never exposed to or persisted inside shared cached layer images.
 */
const ALLOWED_BUILD_ENV_KEYS = new Set(["SSHELL_PWSH_VERSION"]);
function extractBuildEnv(env) {
    if (!env)
        return undefined;
    const out = {};
    for (const [k, v] of Object.entries(env)) {
        if (ALLOWED_BUILD_ENV_KEYS.has(k) && v !== "") {
            out[k] = v;
        }
    }
    return Object.keys(out).length > 0 ? out : undefined;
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
export async function startSessionWithPresets(options) {
    const presets = options.presets ?? [];
    const log = options.log ?? ((msg) => process.stderr.write(`${msg}\n`));
    const netMode = resolveNetworkMode(options);
    if (presets.length > 0 && options.useCache !== false) {
        const resolved = await resolveOrBuildPresetLayer({
            distro: options.distro,
            presets,
            netMode,
            rebuild: options.rebuildCache,
            cacheDir: options.cacheDir,
            buildEnv: extractBuildEnv(options.env),
            log,
        });
        const session = await SandboxSession.start({
            distro: options.distro,
            netMode,
            ...(options.netDevice ? { netDevice: options.netDevice } : {}),
            cpus: options.cpus,
            memoryMiB: options.memoryMiB,
            fs: options.fs,
            mountPoint: options.mountPoint,
            extraMounts: options.extraMounts,
            commands: options.commands,
            ...(resolved
                ? {
                    dataDiskPath: resolved.layerPath,
                    dataDiskSnapshot: true,
                }
                : {}),
        });
        for (const preset of presets) {
            log(`[preset:${preset.name}] ${preset.readyHint}`);
        }
        return session;
    }
    const session = await SandboxSession.start({
        distro: options.distro,
        netMode,
        ...(options.netDevice ? { netDevice: options.netDevice } : {}),
        cpus: options.cpus,
        memoryMiB: options.memoryMiB,
        fs: options.fs,
        mountPoint: options.mountPoint,
        extraMounts: options.extraMounts,
        commands: options.commands,
        dataDiskPath: options.dataDiskPath,
        dataDiskSnapshot: options.dataDiskSnapshot,
    });
    try {
        if (presets.length > 0) {
            await applyPresetsToSession(session, presets, {
                env: options.env,
                log,
            });
        }
        return session;
    }
    catch (err) {
        await session.stop();
        throw err;
    }
}
export class UnkernelBackend {
    async run(options) {
        const session = await startSessionWithPresets({
            distro: options.distro,
            netMode: options.netMode,
            enableNet: options.enableNet,
            cpus: options.cpus,
            memoryMiB: options.memoryMiB,
            fs: options.fs,
            presets: options.presets,
            env: options.env,
            useCache: options.useCache,
            rebuildCache: options.rebuildCache,
            cacheDir: options.cacheDir,
        });
        try {
            if (options.forwards) {
                for (const spec of options.forwards) {
                    const fwd = await session.forward(spec.hostPort, spec.guestPort);
                    process.stderr.write(`Forwarding 127.0.0.1:${fwd.hostPort} -> guest:${fwd.guestPort}\n`);
                }
            }
            const interactive = isInteractiveTty();
            const { cols, rows } = getTerminalSize();
            const hasCommand = Boolean(options.command && options.command.length > 0);
            if (hasCommand && !interactive) {
                const [file, ...args] = options.command;
                const sub = await session.spawnPipes(file, args, {
                    env: options.env,
                });
                return await wireSubprocessToHost(sub);
            }
            const [file, ...args] = hasCommand ? options.command : ["/bin/sh"];
            const pty = await session.spawnPty(file, args, {
                cols,
                rows,
                term: process.env.TERM || "xterm-256color",
                env: options.env,
            });
            return await wirePtyToHost(pty);
        }
        finally {
            await session.stop();
        }
    }
}
//# sourceMappingURL=unkernel.js.map