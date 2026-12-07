import path from "node:path";
import { NetStack } from "unkernel";
import { parseMemoryMiB, SandboxSession } from "../backend/session.js";
import { OverlayFs } from "../fs/overlay-fs.js";
import { createManagedBackend } from "./backend.js";
import { NetworkPolicy } from "./policy.js";
async function pipeLines(stream, prefix, log) {
    const decoder = new TextDecoder();
    let buf = "";
    const reader = stream.getReader();
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done)
                break;
            buf += decoder.decode(value, { stream: true });
            let nl;
            while ((nl = buf.indexOf("\n")) >= 0) {
                log(`${prefix}${buf.slice(0, nl)}`);
                buf = buf.slice(nl + 1);
            }
        }
    }
    catch {
        // The VM went away.
    }
    if (buf)
        log(`${prefix}${buf}`);
}
/**
 * A set of sandbox VMs wired together by a network manifest. Each VM gets
 * a private `NetStack` whose backend enforces the compiled policy; VM-to-VM
 * traffic is carried over vsock, so nothing is exposed on the host except
 * explicit `publish` entries (bound to 127.0.0.1).
 */
export class NetworkGroup {
    policy;
    services = new Map();
    vms = new Map();
    stopped = false;
    constructor(policy) {
        this.policy = policy;
    }
    static async start(config, options = {}) {
        const group = new NetworkGroup(new NetworkPolicy(config));
        const log = options.log ?? (() => { });
        const baseDir = options.baseDir ?? process.cwd();
        try {
            // Boot every VM first so peers exist before any command runs.
            for (const name of group.policy.serviceNames) {
                const svc = group.policy.service(name);
                log(`starting ${name} (${svc.distro}, ${group.policy.addressOf(name)})`);
                const backend = createManagedBackend({
                    policy: group.policy,
                    service: name,
                    peers: (peer) => group.vms.get(peer),
                    ...(options.onFlow ? { onFlow: options.onFlow } : {}),
                });
                const session = await SandboxSession.start({
                    distro: svc.distro,
                    netDevice: new NetStack({ backend, hostLoopback: true }),
                    ...(svc.cpus !== undefined ? { cpus: svc.cpus } : {}),
                    ...(svc.memory !== undefined
                        ? { memoryMiB: parseMemoryMiB(String(svc.memory)) }
                        : {}),
                    ...(svc.mount
                        ? { fs: new OverlayFs(path.resolve(baseDir, svc.mount)) }
                        : {}),
                });
                group.vms.set(name, session.vm);
                group.services.set(name, {
                    name,
                    address: group.policy.addressOf(name),
                    session,
                    forwards: [],
                });
            }
            for (const name of group.policy.serviceNames) {
                const svc = group.policy.service(name);
                const running = group.services.get(name);
                let proc;
                if (svc.command) {
                    proc = await running.session.spawnPipes("/bin/sh", ["-c", svc.command], {
                        env: svc.env,
                    });
                    void pipeLines(proc.stdout, `[${name}] `, log);
                    void pipeLines(proc.stderr, `[${name}] `, log);
                    void proc.ended.then((end) => {
                        if (!group.stopped) {
                            log(`[${name}] command ended (${end.type === "exit" ? `exit ${end.code}` : end.type})`);
                        }
                    });
                }
                const forwards = [];
                for (const pub of svc.publish) {
                    const fwd = await running.session.forward(pub.hostPort, pub.guestPort);
                    forwards.push(fwd);
                    log(`published ${name}:${pub.guestPort} at http://127.0.0.1:${fwd.hostPort}`);
                }
                group.services.set(name, { ...running, process: proc, forwards });
            }
        }
        catch (err) {
            await group.stop();
            throw err;
        }
        return group;
    }
    get(name) {
        const svc = this.services.get(name);
        if (!svc)
            throw new Error(`Unknown service ${JSON.stringify(name)}`);
        return svc;
    }
    list() {
        return [...this.services.values()];
    }
    /** Stop every VM (idempotent). */
    async stop() {
        if (this.stopped)
            return;
        this.stopped = true;
        const all = [...this.services.values()];
        await Promise.allSettled(all.map(async (svc) => {
            await svc.process?.close().catch(() => { });
            await svc.session.stop();
        }));
        this.services.clear();
        this.vms.clear();
    }
}
//# sourceMappingURL=group.js.map