import {
  directBackend,
  type KernelInstance,
  type NetBackend,
  type NetConnection,
  type NetConnectionEvents,
} from "unkernel";
import type { NetworkPolicy } from "./policy.js";

/** A decision the data plane made, for logging and `sshell network up` output. */
export interface FlowEvent {
  source: string;
  kind: "connect" | "lookup" | "udp";
  target: string;
  allowed: boolean;
  reason: string;
}

export interface ManagedBackendOptions {
  policy: NetworkPolicy;
  /** The manager-assigned identity of the VM this backend serves. */
  service: string;
  /** Running peer VMs, looked up at connect time. */
  peers: (name: string) => KernelInstance | undefined;
  /** Upstream for allowed host/external traffic. Default directBackend(). */
  upstream?: NetBackend;
  onFlow?: (event: FlowEvent) => void;
  /** Timeout for reaching a peer's listening port. Default 5000 ms. */
  peerConnectTimeoutMs?: number;
}

function refused(reason: string): Error {
  return Object.assign(new Error(`connection refused by sshell network policy: ${reason}`), {
    code: "ECONNREFUSED",
  });
}

function nxdomain(name: string): Error {
  return Object.assign(new Error(`${name}: not found`), { code: "ENOTFOUND" });
}

/** A NetConnection that closes with an error on the next tick. */
function refusedConnection(ev: NetConnectionEvents, err: Error): NetConnection {
  let destroyed = false;
  queueMicrotask(() => {
    if (!destroyed) ev.onClose(err);
  });
  return {
    write() {},
    end() {},
    destroy() {
      destroyed = true;
    },
    pause() {},
    resume() {},
    buffered: 0,
  };
}

/**
 * Bridge a guest TCP flow to a TCP port on a peer VM's loopback over
 * vsock. Supports backpressure (pause/resume, buffered + onDrain),
 * half-close in both directions and abort.
 */
export function peerConnection(
  target: KernelInstance,
  port: number,
  ev: NetConnectionEvents,
  timeoutMs: number,
): NetConnection {
  let destroyed = false;
  let closed = false;
  let buffered = 0;
  let paused = false;
  let resumeWaiter: (() => void) | undefined;
  let endRequested = false;
  const pending: Uint8Array[] = [];
  let sock: Awaited<ReturnType<KernelInstance["connect"]>> | undefined;
  let writer: WritableStreamDefaultWriter<Uint8Array> | undefined;

  const finish = (err: Error | null): void => {
    if (closed || destroyed) return;
    closed = true;
    ev.onClose(err);
  };

  const send = (chunk: Uint8Array, accounted = false): void => {
    if (!accounted) buffered += chunk.byteLength;
    writer!.write(chunk).then(
      () => {
        buffered -= chunk.byteLength;
        if (buffered === 0 && !destroyed && !closed) ev.onDrain();
      },
      () => {},
    );
  };

  let readDone = false;
  let writeDone = false;
  const maybeFinish = (): void => {
    if (readDone && writeDone) finish(null);
  };

  (async () => {
    try {
      sock = await target.connect(port, { timeout: timeoutMs });
    } catch {
      finish(refused(`peer port ${port} is not accepting connections`));
      return;
    }
    if (destroyed) {
      void sock.close().catch(() => {});
      return;
    }
    writer = sock.writable.getWriter();
    ev.onConnect();
    for (const chunk of pending.splice(0)) send(chunk, true);
    if (endRequested) {
      writer.close().then(
        () => {
          writeDone = true;
          maybeFinish();
        },
        () => {},
      );
    }
    void sock.closed.then((how) => {
      if (how === "reset") {
        finish(Object.assign(new Error("connection reset by peer"), { code: "ECONNRESET" }));
      } else {
        writeDone = true;
        maybeFinish();
      }
    });
    const reader = sock.readable.getReader();
    try {
      for (;;) {
        if (paused) {
          await new Promise<void>((r) => {
            resumeWaiter = r;
          });
        }
        if (destroyed) return;
        const { done, value } = await reader.read();
        if (done) break;
        if (destroyed) return;
        ev.onData(value);
      }
      if (!destroyed && !closed) ev.onEnd();
      readDone = true;
      maybeFinish();
    } catch (err) {
      finish(err as Error);
    }
  })();

  return {
    write(data) {
      if (destroyed || closed || endRequested) return;
      const copy = data.slice();
      if (writer) send(copy);
      else {
        pending.push(copy);
        buffered += copy.byteLength;
      }
    },
    end() {
      if (endRequested) return;
      endRequested = true;
      if (writer) {
        writer.close().then(
          () => {
            writeDone = true;
            maybeFinish();
          },
          () => {},
        );
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      resumeWaiter?.();
      if (writer) writer.abort().catch(() => {});
      if (sock) void sock.close().catch(() => {});
    },
    pause() {
      paused = true;
    },
    resume() {
      paused = false;
      const r = resumeWaiter;
      resumeWaiter = undefined;
      r?.();
    },
    get buffered() {
      return buffered;
    },
  };
}

/**
 * The per-VM NetBackend behind `new NetStack({ backend, hostLoopback: true })`.
 * Every new flow is checked against the compiled policy, keyed by the
 * manager-assigned service identity. Allowed peer flows go over vsock to
 * the peer VM; allowed host/external flows go to the upstream backend.
 * Denied flows are refused (the guest sees ECONNREFUSED / NXDOMAIN).
 */
export function createManagedBackend(opts: ManagedBackendOptions): NetBackend {
  const { policy, service } = opts;
  const upstream = opts.upstream ?? directBackend();
  const timeout = opts.peerConnectTimeoutMs ?? 5000;
  const report = (event: Omit<FlowEvent, "source">): void => {
    opts.onFlow?.({ source: service, ...event });
  };

  const backend: NetBackend = {
    connect(addr, ev) {
      const dest = policy.classify(addr.host);
      const label =
        dest.kind === "peer"
          ? `${dest.service}:${addr.port}`
          : dest.kind === "host"
            ? `host:${addr.port}`
            : `${addr.host}:${addr.port}`;
      const decision = policy.decide(service, dest, addr.port);
      report({ kind: "connect", target: label, ...decision });
      if (!decision.allowed) return refusedConnection(ev, refused(decision.reason));
      if (dest.kind === "peer") {
        const vm = opts.peers(dest.service);
        if (!vm) {
          return refusedConnection(ev, refused(`${dest.service} is not running`));
        }
        return peerConnection(vm, addr.port, ev, timeout);
      }
      return upstream.connect(addr, ev);
    },

    async lookup(name) {
      const internal = policy.resolveInternal(service, name);
      if (internal === null) {
        report({ kind: "lookup", target: name, allowed: false, reason: "no such service on a shared network" });
        throw nxdomain(name);
      }
      if (internal !== undefined) {
        report({ kind: "lookup", target: name, allowed: true, reason: "internal name" });
        return internal;
      }
      const decision = policy.decideLookup(service, name);
      report({ kind: "lookup", target: name, ...decision });
      if (!decision.allowed) throw nxdomain(name);
      const ips = policy.approveLookup(service, name, await upstream.lookup(name));
      if (ips.length === 0) throw nxdomain(name);
      return ips;
    },

    close() {
      upstream.close?.();
    },
  };

  // Datagrams are only relayed when nothing restricts this VM's egress.
  const svc = policy.service(service);
  if (upstream.udp && svc.egress === "full" && !svc.access.egress) {
    const udp = upstream.udp.bind(upstream);
    backend.udp = (addr, ev) => {
      const dest = policy.classify(addr.host);
      if (dest.kind === "peer" || dest.kind === "invalid") {
        report({ kind: "udp", target: `${addr.host}:${addr.port}`, allowed: false, reason: "UDP between services is not supported" });
        queueMicrotask(() => ev.onClose(refused("UDP between services is not supported")));
        return { send() {}, close() {} };
      }
      return udp(addr, ev);
    };
  }
  return backend;
}
