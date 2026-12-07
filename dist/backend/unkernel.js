import { applyPresetsToSession } from "../presets/index.js";
import { getTerminalSize, isInteractiveTty, wirePtyToHost, wireSubprocessToHost, } from "../utils/tty.js";
import { SandboxSession } from "./session.js";
export class UnkernelBackend {
    async run(options) {
        const session = await SandboxSession.start({
            distro: options.distro,
            netMode: options.netMode,
            enableNet: options.enableNet,
            cpus: options.cpus,
            memoryMiB: options.memoryMiB,
            fs: options.fs,
        });
        try {
            if (options.forwards) {
                for (const spec of options.forwards) {
                    const fwd = await session.forward(spec.hostPort, spec.guestPort);
                    process.stderr.write(`Forwarding 127.0.0.1:${fwd.hostPort} -> guest:${fwd.guestPort}\n`);
                }
            }
            if (options.presets && options.presets.length > 0) {
                await applyPresetsToSession(session, options.presets, {
                    env: options.env,
                });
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