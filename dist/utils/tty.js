export function getTerminalSize() {
    return {
        cols: process.stdout.columns || 80,
        rows: process.stdout.rows || 24,
    };
}
export function isInteractiveTty() {
    return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}
/**
 * Put process.stdin into raw mode when running in an interactive TTY, and
 * return an idempotent restore function that always restores the previous
 * terminal state.
 */
export function enterRawMode() {
    const stdin = process.stdin;
    const canSetRaw = Boolean(stdin.isTTY && typeof stdin.setRawMode === "function");
    const wasRaw = canSetRaw ? Boolean(stdin.isRaw) : false;
    if (canSetRaw) {
        stdin.setRawMode(true);
    }
    stdin.resume();
    let restored = false;
    const restore = () => {
        if (restored)
            return;
        restored = true;
        process.off("exit", restore);
        if (canSetRaw && stdin.isTTY) {
            try {
                stdin.setRawMode(wasRaw);
            }
            catch {
                // Ignore errors if TTY stream is already closing
            }
        }
        try {
            stdin.pause();
        }
        catch {
            // Ignore errors on closed stdin
        }
    };
    process.once("exit", restore);
    return restore;
}
export function exitCodeFromPtyEnd(end) {
    switch (end.type) {
        case "exit":
            return end.code;
        case "signal":
            return 128 + end.signal;
        case "closed":
            return 0;
        case "lost":
            return 1;
    }
}
/**
 * Wire a guest PTY to host stdin/stdout with raw mode and terminal resize
 * forwarding. Guarantees host terminal state is restored in a finally block.
 */
export async function wirePtyToHost(pty) {
    const interactive = isInteractiveTty();
    const restoreRawMode = interactive ? enterRawMode() : () => { };
    let writeChain = Promise.resolve();
    let closed = false;
    const onStdinData = (chunk) => {
        if (closed)
            return;
        const data = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
        writeChain = writeChain
            .then(() => pty.write(data))
            .catch(() => {
            // Ignore write errors if PTY closed concurrently
        });
    };
    const onResize = () => {
        if (closed)
            return;
        const { cols, rows } = getTerminalSize();
        try {
            pty.resize(cols, rows);
        }
        catch {
            // Ignore resize errors if PTY already ended
        }
    };
    const onSigTerm = () => {
        try {
            pty.kill("SIGTERM");
        }
        catch {
            // Ignore
        }
    };
    process.stdin.on("data", onStdinData);
    if (!interactive) {
        process.stdin.resume();
    }
    if (process.stdout.isTTY) {
        process.stdout.on("resize", onResize);
    }
    process.on("SIGTERM", onSigTerm);
    try {
        // Drain pty.output completely — unkernel settles pty.ended once output is
        // read up to the EXIT marker.
        const outputDrain = (async () => {
            const reader = pty.output.getReader();
            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done)
                        break;
                    if (value && value.length > 0) {
                        process.stdout.write(value);
                    }
                }
            }
            finally {
                reader.releaseLock();
            }
        })();
        const [end] = await Promise.all([pty.ended, outputDrain]);
        return exitCodeFromPtyEnd(end);
    }
    finally {
        closed = true;
        process.stdin.off("data", onStdinData);
        if (process.stdout.isTTY) {
            process.stdout.off("resize", onResize);
        }
        process.off("SIGTERM", onSigTerm);
        restoreRawMode();
        if (!interactive) {
            try {
                process.stdin.pause();
            }
            catch {
                // Ignore
            }
        }
    }
}
/**
 * Wire a non-PTY guest Subprocess (pipes) to host stdio for non-interactive
 * command execution.
 */
export async function wireSubprocessToHost(sub) {
    const writer = sub.stdin.getWriter();
    let stdinClosed = false;
    const closeStdin = () => {
        if (stdinClosed)
            return;
        stdinClosed = true;
        writer.close().catch(() => { });
    };
    const onData = (chunk) => {
        if (stdinClosed)
            return;
        const data = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
        writer.write(data).catch(() => { });
    };
    const onEnd = () => {
        closeStdin();
    };
    const onSigInt = () => {
        try {
            sub.kill("SIGINT");
        }
        catch {
            // Ignore
        }
    };
    const onSigTerm = () => {
        try {
            sub.kill("SIGTERM");
        }
        catch {
            // Ignore
        }
    };
    if (process.stdin.readableEnded) {
        closeStdin();
    }
    else {
        process.stdin.on("data", onData);
        process.stdin.once("end", onEnd);
        process.stdin.once("close", onEnd);
        process.stdin.resume();
    }
    process.on("SIGINT", onSigInt);
    process.on("SIGTERM", onSigTerm);
    const drainStream = async (stream, target) => {
        const reader = stream.getReader();
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done)
                    break;
                if (value && value.length > 0) {
                    target.write(value);
                }
            }
        }
        finally {
            reader.releaseLock();
        }
    };
    try {
        const [end] = await Promise.all([
            sub.ended,
            drainStream(sub.stdout, process.stdout),
            drainStream(sub.stderr, process.stderr),
        ]);
        return exitCodeFromPtyEnd(end);
    }
    finally {
        process.stdin.off("data", onData);
        process.stdin.off("end", onEnd);
        process.stdin.off("close", onEnd);
        process.off("SIGINT", onSigInt);
        process.off("SIGTERM", onSigTerm);
        closeStdin();
        try {
            process.stdin.pause();
        }
        catch {
            // Ignore
        }
    }
}
//# sourceMappingURL=tty.js.map