import net from "node:net";
/**
 * Parse a port forwarding spec such as "3000:8080" (host:guest) or "8080"
 * (same port on host and guest). Host port 0 requests an OS-assigned port.
 */
export function parseForwardSpec(spec) {
    const parts = spec.split(":");
    if (parts.length === 1) {
        const port = Number(parts[0]);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
            throw new Error(`Invalid port forward spec: ${JSON.stringify(spec)}`);
        }
        return { hostPort: port, guestPort: port };
    }
    if (parts.length === 2) {
        const hostPort = Number(parts[0]);
        const guestPort = Number(parts[1]);
        if (!Number.isInteger(hostPort) ||
            hostPort < 0 ||
            hostPort > 65535 ||
            !Number.isInteger(guestPort) ||
            guestPort < 1 ||
            guestPort > 65535) {
            throw new Error(`Invalid port forward spec: ${JSON.stringify(spec)}`);
        }
        return { hostPort, guestPort };
    }
    throw new Error(`Invalid port forward spec ${JSON.stringify(spec)}. Expected HOST:GUEST or PORT.`);
}
/**
 * Bind a local TCP server on 127.0.0.1:<hostPort> and proxy each connection
 * over unkernel's vsock transport to guest 127.0.0.1:<guestPort>.
 * Works even when host networking (--net) is completely disabled.
 */
export async function forwardPort(vm, hostPort, guestPort) {
    const activeSockets = new Set();
    const server = net.createServer((socket) => {
        activeSockets.add(socket);
        socket.on("close", () => activeSockets.delete(socket));
        socket.pause();
        vm.connect(guestPort)
            .then((guestSock) => {
            if (socket.destroyed) {
                guestSock.close();
                return;
            }
            const writer = guestSock.writable.getWriter();
            let writerClosed = false;
            const closeWriter = () => {
                if (writerClosed)
                    return;
                writerClosed = true;
                writer.close().catch(() => { });
            };
            // Host TCP -> Guest vsock
            socket.on("data", (chunk) => {
                if (writerClosed)
                    return;
                socket.pause();
                writer
                    .write(chunk)
                    .then(() => {
                    if (!socket.destroyed)
                        socket.resume();
                })
                    .catch(() => {
                    socket.destroy();
                });
            });
            socket.on("end", () => {
                closeWriter();
            });
            socket.on("error", () => {
                guestSock.close();
            });
            socket.on("close", () => {
                guestSock.close();
            });
            // Guest vsock -> Host TCP
            const reader = guestSock.readable.getReader();
            (async () => {
                try {
                    while (true) {
                        const { done, value } = await reader.read();
                        if (done)
                            break;
                        if (value && value.byteLength > 0 && !socket.destroyed) {
                            const ok = socket.write(value);
                            if (!ok) {
                                await new Promise((resolve) => {
                                    socket.once("drain", resolve);
                                    socket.once("close", resolve);
                                });
                            }
                        }
                    }
                    if (!socket.destroyed) {
                        socket.end();
                    }
                }
                catch {
                    socket.destroy();
                }
                finally {
                    reader.releaseLock();
                }
            })();
            socket.resume();
        })
            .catch(() => {
            socket.destroy();
        });
    });
    await new Promise((resolve, reject) => {
        const onError = (err) => {
            server.off("listening", onListening);
            reject(err);
        };
        const onListening = () => {
            server.off("error", onError);
            resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(hostPort, "127.0.0.1");
    });
    const addr = server.address();
    const actualHostPort = addr && typeof addr === "object" ? addr.port : hostPort;
    let closed = false;
    return {
        hostPort: actualHostPort,
        guestPort,
        async close() {
            if (closed)
                return;
            closed = true;
            for (const sock of activeSockets) {
                sock.destroy();
            }
            activeSockets.clear();
            await new Promise((resolve) => {
                server.close(() => resolve());
            });
        },
    };
}
//# sourceMappingURL=forward.js.map