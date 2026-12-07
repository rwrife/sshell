import { getTerminalSize, isInteractiveTty, wirePtyToHost, wireSubprocessToHost, } from "../utils/tty.js";
import { SandboxSession } from "./session.js";
export class UnkernelBackend {
    async run(options) {
        const session = await SandboxSession.start({
            distro: options.distro,
            netMode: options.netMode,
            enableNet: options.enableNet,
            fs: options.fs,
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
                const sub = await session.spawnPipes(file, args);
                return await wireSubprocessToHost(sub);
            }
            const [file, ...args] = hasCommand ? options.command : ["/bin/sh"];
            const pty = await session.spawnPty(file, args, {
                cols,
                rows,
                term: process.env.TERM || "xterm-256color",
            });
            return await wirePtyToHost(pty);
        }
        finally {
            await session.stop();
        }
    }
}
//# sourceMappingURL=unkernel.js.map