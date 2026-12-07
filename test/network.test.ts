import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runNetworkCli } from "../src/network/cli.js";
import {
  isPublicIPv4,
  NetworkConfigError,
  NetworkGroup,
  NetworkPolicy,
  parseNetworkConfig,
} from "../src/network/index.js";

const tiered = {
  version: 1,
  networks: {
    backend: {
      connections: [{ from: "web", to: "db", tcp: [5432] }],
    },
  },
  services: {
    web: {
      networks: ["backend"],
      publish: [{ hostPort: 0, guestPort: 8080 }],
    },
    db: {
      networks: ["backend"],
      egress: "none",
      access: { ingress: [{ from: { service: "web" }, tcp: [5432] }] },
    },
    tool: {},
  },
};

describe("network manifest parsing", () => {
  it("applies wide-open defaults", () => {
    const cfg = parseNetworkConfig({ version: 1, services: { app: {} } });
    expect(cfg.services.app).toMatchObject({
      distro: "alpine",
      networks: [],
      egress: "full",
      hostServices: [],
      publish: [],
      access: {},
    });
  });

  it.each([
    [{ version: 2, services: { a: {} } }, /version/],
    [{ version: 1, services: { a: { bogus: 1 } } }, /unknown field "bogus"/],
    [{ version: 1, services: { a: { networks: ["nope"] } } }, /unknown network/],
    [{ version: 1, services: { host: {} } }, /reserved/],
    [{ version: 1, services: { vesyx: {} } }, /reserved/],
    [{ version: 1, services: { a: { egress: "lan" } } }, /egress/],
    [
      {
        version: 1,
        networks: { n: { connections: [{ from: "a", to: "b", tcp: [1] }] } },
        services: { a: { networks: ["n"] }, b: {} },
      },
      /not a member/,
    ],
    [
      {
        version: 1,
        services: {
          a: { access: { egress: [{ to: { dns: "*.example.com" }, tcp: [443] }] } },
        },
      },
      /invalid external DNS name/,
    ],
    [
      {
        version: 1,
        services: {
          a: { access: { egress: [{ to: { service: "ghost" }, tcp: [1] }] } },
        },
      },
      /unknown service "ghost"/,
    ],
  ])("rejects invalid manifest %#", (input, msg) => {
    expect(() => parseNetworkConfig(input)).toThrow(NetworkConfigError);
    expect(() => parseNetworkConfig(input)).toThrow(msg);
  });
});

describe("network policy", () => {
  const policy = new NetworkPolicy(parseNetworkConfig(tiered));
  const peer = (s: string) => ({ kind: "peer" as const, service: s });

  it("assigns stable per-service addresses", () => {
    expect(policy.addressOf("web")).toBe("10.89.0.10");
    expect(policy.addressOf("db")).toBe("10.89.0.11");
    expect(policy.classify("10.89.0.11")).toEqual(peer("db"));
    expect(policy.classify("10.89.0.99").kind).toBe("invalid");
    expect(policy.classify("127.0.0.1")).toEqual({ kind: "host" });
  });

  it("enforces network connection rules and per-VM allowlists", () => {
    expect(policy.decide("web", peer("db"), 5432).allowed).toBe(true);
    expect(policy.decide("web", peer("db"), 22).allowed).toBe(false);
    expect(policy.decide("db", peer("web"), 8080).allowed).toBe(false);
    expect(policy.decide("tool", peer("db"), 5432).reason).toMatch(/share no network/);
  });

  it("scopes service DNS to shared networks", () => {
    expect(policy.resolveInternal("web", "db")).toEqual(["10.89.0.11"]);
    expect(policy.resolveInternal("web", "db.backend.vesyx.internal")).toEqual([
      "10.89.0.11",
    ]);
    expect(policy.resolveInternal("tool", "db")).toBeNull();
    expect(policy.resolveInternal("tool", "nosuch")).toBeNull();
    expect(policy.resolveInternal("web", "example.com")).toBeUndefined();
    expect(policy.resolveInternal("web", "host.vesyx.internal")).toEqual(["10.0.2.2"]);
    expect(policy.resolveInternal("db", "host.vesyx.internal")).toBeNull();
  });

  it("applies egress ceilings for host and external traffic", () => {
    const ext = { kind: "external" as const, ip: "1.1.1.1" };
    expect(policy.decide("web", ext, 443).allowed).toBe(true);
    expect(policy.decide("web", { kind: "host" }, 5000).allowed).toBe(true);
    expect(policy.decide("db", ext, 443).allowed).toBe(false);
    expect(policy.decide("db", { kind: "host" }, 5000).allowed).toBe(false);
    expect(policy.decideLookup("db", "example.com").allowed).toBe(false);
  });

  it("supports internet-only egress and endpoint allowlists", () => {
    const p = new NetworkPolicy(
      parseNetworkConfig({
        version: 1,
        services: {
          api: {
            egress: "internet",
            hostServices: [11434],
            access: {
              egress: [
                { to: { cidr: "203.0.113.0/24" }, tcp: [443] },
                { to: { dns: "api.example.com" }, tcp: [443] },
                { to: { host: true }, tcp: [11434] },
              ],
            },
          },
        },
      }),
    );
    const ext = (ip: string) => ({ kind: "external" as const, ip });
    // Documentation ranges are non-public, so "internet" refuses even an allowlisted CIDR.
    expect(p.decide("api", ext("203.0.113.5"), 443).allowed).toBe(false);
    expect(p.decide("api", ext("8.8.8.8"), 443).allowed).toBe(false);
    expect(p.decide("api", ext("192.168.1.1"), 443).allowed).toBe(false);
    expect(p.decide("api", { kind: "host" }, 11434).allowed).toBe(true);
    expect(p.decide("api", { kind: "host" }, 22).allowed).toBe(false);

    expect(p.decideLookup("api", "evil.example.com").allowed).toBe(false);
    expect(p.decideLookup("api", "api.example.com").allowed).toBe(true);
    expect(p.approveLookup("api", "api.example.com", ["93.184.216.34", "10.0.0.1"])).toEqual([
      "93.184.216.34",
    ]);
    expect(p.decide("api", ext("93.184.216.34"), 443).allowed).toBe(true);
    expect(p.decide("api", ext("93.184.216.34"), 80).allowed).toBe(false);
  });

  it("classifies public IPv4 addresses", () => {
    expect(isPublicIPv4("1.1.1.1")).toBe(true);
    for (const ip of ["10.1.2.3", "127.0.0.1", "169.254.169.254", "100.64.0.1", "172.20.0.1", "224.0.0.1", "::1"]) {
      expect(isPublicIPv4(ip)).toBe(false);
    }
  });
});

describe("vesyx network CLI", () => {
  const example = (name: string) =>
    path.join(__dirname, "..", "examples", "networks", `${name}.network.json`);

  async function run(argv: string[]): Promise<{ code: number; out: string }> {
    let out = "";
    const capture = (chunk: unknown) => {
      out += String(chunk);
      return true;
    };
    const so = vi.spyOn(process.stdout, "write").mockImplementation(capture);
    const se = vi.spyOn(process.stderr, "write").mockImplementation(capture);
    try {
      return { code: await runNetworkCli(argv), out };
    } finally {
      so.mockRestore();
      se.mockRestore();
    }
  }

  it("validates the bundled example manifests", async () => {
    for (const name of ["shared", "web-db", "allowlist"]) {
      const res = await run(["validate", example(name)]);
      expect(res.code, res.out).toBe(0);
      expect(res.out).toContain("is valid");
    }
  });

  it("explains allow/deny decisions with exit codes", async () => {
    const webDb = example("web-db");
    const allowed = await run(["check", webDb, "--from", "web", "--to", "db", "--port", "5432"]);
    expect(allowed).toMatchObject({ code: 0 });
    expect(allowed.out).toMatch(/^ALLOW/);

    const denied = await run(["check", webDb, "--from", "db", "--to", "web", "--port", "8080"]);
    expect(denied.code).toBe(1);
    expect(denied.out).toMatch(/^DENY: no connection rule db -> web/);

    expect((await run(["check", webDb, "--from", "host", "--to", "web", "--port", "8080"])).code).toBe(0);
    expect((await run(["check", webDb, "--from", "host", "--to", "db", "--port", "5432"])).code).toBe(1);
    expect((await run(["check", example("allowlist"), "--from", "agent", "--to-dns", "evil.example.com", "--port", "443"])).code).toBe(1);
    expect((await run(["check", webDb, "--from", "web", "--port", "1"])).code).toBe(2);
    expect((await run(["validate", "/nonexistent/x.json"])).code).toBe(2);
  });
});

describe("live managed network group", () => {
  it(
    "publishes web to the host, lets only web reach db, and isolates others",
    async () => {
      const waitEth =
        "for i in $(seq 1 60); do ip addr show eth0 2>/dev/null | grep -q '10.0.2.' && break; sleep 0.05; done";
      const cfg = parseNetworkConfig({
        version: 1,
        networks: {
          backend: { connections: [{ from: "web", to: "db", tcp: [5432] }] },
          other: {},
        },
        services: {
          web: {
            networks: ["backend"],
            memory: "256m",
            command:
              "printf '#!/bin/sh\\nprintf \"HTTP/1.0 200 OK\\\\r\\\\nContent-Length: 7\\\\r\\\\n\\\\r\\\\nweb-ok\\\\n\"\\n' > /tmp/http && chmod +x /tmp/http && exec nc -lk -p 8080 -e /tmp/http",
            publish: [{ hostPort: 0, guestPort: 8080 }],
          },
          db: {
            networks: ["backend", "other"],
            memory: "256m",
            egress: "none",
            command:
              "nc -lk -p 6000 -e /bin/echo db-ok & exec nc -lk -p 5432 -e /bin/echo db-ok",
            access: {
              ingress: [{ from: { service: "web" }, tcp: [5432, 6000] }],
            },
          },
          intruder: { networks: ["other"], memory: "256m" },
        },
      });
      const flows: string[] = [];
      const group = await NetworkGroup.start(cfg, {
        onFlow: (f) => flows.push(`${f.source}->${f.target}:${f.allowed}`),
      });
      try {
        const web = group.get("web").session;
        const db = group.get("db").session;
        const intruder = group.get("intruder").session;
        await web.waitForPort(8080);
        await db.waitForPort(5432);
        await db.waitForPort(6000);

        const hostPort = group.get("web").forwards[0]!.hostPort;
        const res = await fetch(`http://127.0.0.1:${hostPort}/`);
        expect((await res.text()).trim()).toBe("web-ok");

        const sh = async (s: typeof web, cmd: string) =>
          (await s.exec("/bin/sh", ["-c", `${waitEth}; ${cmd}`])).stdout;

        expect(await sh(web, "nc -w 3 db 5432 </dev/null")).toContain("db-ok");
        expect(await sh(web, "nc -w 3 db.backend.vesyx.internal 5432 </dev/null")).toContain("db-ok");
        // Allowed by db's ingress list but not by the network's connection rules.
        expect(await sh(web, "nc -w 2 db 6000 </dev/null || echo DENIED")).toContain("DENIED");
        // db can resolve web, but the network only allows web -> db.
        expect(await sh(db, "nc -w 2 web 8080 </dev/null || echo DENIED")).toContain("DENIED");
        // db has egress "none": no host, no internet, no external DNS.
        expect(await sh(db, "nslookup example.com >/dev/null 2>&1 || echo NO_DNS")).toContain("NO_DNS");
        // intruder shares "other" with db, but db's ingress allowlist only admits web.
        expect(await sh(intruder, "nc -w 2 db 5432 </dev/null || echo DENIED")).toContain("DENIED");
        // intruder cannot even resolve web (no shared network), nor reach it by address.
        expect(await sh(intruder, "nslookup web >/dev/null 2>&1 || echo NO_NAME")).toContain("NO_NAME");
        expect(await sh(intruder, "nc -w 2 10.89.0.10 8080 </dev/null || echo DENIED")).toContain("DENIED");

        expect(flows).toContain("web->db:5432:true");
        expect(flows).toContain("intruder->db:5432:false");
      } finally {
        await group.stop();
      }
    },
    120_000,
  );
});
