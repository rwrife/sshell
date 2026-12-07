import http from "node:http";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SandboxSession } from "../src/backend/session.js";
import { parseCliArgs, warnIfImplicitFullNetwork } from "../src/cli.js";

describe("mount & network CLI flag parsing", () => {
  it("defaults to mounting cwd with wide-open networking", () => {
    const opts = parseCliArgs([], "/tmp/project");
    expect(opts.mount).toBe(true);
    expect(opts.workdir).toBe("/tmp/project");
    expect(opts.netMode).toBe("full");
    expect(opts.enableNet).toBe(true);
    expect(opts.explicitNet).toBe(false);
  });

  it("warns only when wide-open networking is implicit", () => {
    const lines: string[] = [];
    const write = (t: string) => lines.push(t);
    expect(warnIfImplicitFullNetwork(parseCliArgs([]), {}, write)).toBe(true);
    expect(lines.join("")).toMatch(/networking is wide open/);
    expect(warnIfImplicitFullNetwork(parseCliArgs(["--net"]), {}, write)).toBe(false);
    expect(warnIfImplicitFullNetwork(parseCliArgs(["--no-net"]), {}, write)).toBe(false);
    expect(warnIfImplicitFullNetwork(parseCliArgs(["--net=local"]), {}, write)).toBe(false);
    expect(
      warnIfImplicitFullNetwork(parseCliArgs([]), { VESYX_NO_NET_WARNING: "1" }, write),
    ).toBe(false);
    expect(lines).toHaveLength(1);
    expect(
      warnIfImplicitFullNetwork(parseCliArgs([]), { VESYX_NO_NET_WARNING: "0" }, write),
    ).toBe(true);
    expect(lines).toHaveLength(2);
  });

  it("routes \"vesyx network ...\" arguments to the network CLI", () => {
    const opts = parseCliArgs(["network", "check", "x.json", "--from", "web", "--to", "db", "--port", "5432"]);
    expect(opts.mode).toBe("network");
    expect(opts.networkArgs).toEqual(["check", "x.json", "--from", "web", "--to", "db", "--port", "5432"]);
  });

  it("supports --mount, --workdir, and --no-mount", () => {
    const m = parseCliArgs(["--mount", "./sub"], "/tmp/base");
    expect(m.mount).toBe(true);
    expect(m.explicitWorkdir).toBe(true);
    expect(m.workdir).toBe(path.resolve("/tmp/base", "./sub"));

    const nm = parseCliArgs(["--no-mount", "--", "sh"]);
    expect(nm.mount).toBe(false);
    expect(nm.command).toEqual(["sh"]);

    expect(() =>
      parseCliArgs(["--no-mount", "--mount", "./other"], "/tmp/base"),
    ).toThrow(/Cannot combine --no-mount/);
  });

  it("parses all --net modes (none, local, full, bare --net, --no-net)", () => {
    expect(parseCliArgs(["--net"]).netMode).toBe("full");
    expect(parseCliArgs(["--net=full"]).netMode).toBe("full");
    expect(parseCliArgs(["--net", "full"]).netMode).toBe("full");
    expect(parseCliArgs(["--net=local"]).netMode).toBe("local");
    expect(parseCliArgs(["--net", "local"]).netMode).toBe("local");
    expect(parseCliArgs(["--net=none"]).netMode).toBe("none");
    expect(parseCliArgs(["--net", "none"]).netMode).toBe("none");
    expect(parseCliArgs(["--no-net"]).netMode).toBe("none");

    expect(parseCliArgs(["--net=local"]).enableNet).toBe(true);
    expect(parseCliArgs(["--net=none"]).enableNet).toBe(false);

    // Bare --net followed by another flag still means full
    const combo = parseCliArgs(["--net", "--no-mount"]);
    expect(combo.netMode).toBe("full");
    expect(combo.mount).toBe(false);

    expect(() => parseCliArgs(["--net=bogus"])).toThrow(/Invalid --net value/);
  });
});

describe("live VM mount & network isolation", () => {
  it(
    "runs with --no-mount and --net=none in full isolation",
    async () => {
      const session = await SandboxSession.start({
        distro: "alpine",
        netMode: "none",
      });
      try {
        expect(session.fs).toBeUndefined();
        expect(session.netMode).toBe("none");

        const res = await session.exec("/bin/sh", [
          "-c",
          "pwd && test ! -e /work && ls /sys/class/net",
        ]);
        expect(res.exitCode).toBe(0);
        expect(res.stdout).toContain("/home/user");
        // Only loopback interface exists when netMode === "none"
        expect(res.stdout).not.toContain("eth0");
      } finally {
        await session.stop();
      }
    },
    30_000,
  );

  it(
    "allows host loopback access via 10.0.2.2 and host.vesyx.local in --net=local while blocking internet and external DNS",
    async () => {
      // Spin up a local HTTP server strictly on host 127.0.0.1
      const hostServer = http.createServer((_req, res) => {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("hello-from-host-loopback");
      });
      await new Promise<void>((resolve) =>
        hostServer.listen(0, "127.0.0.1", () => resolve()),
      );
      const addr = hostServer.address();
      const hostPort = addr && typeof addr === "object" ? addr.port : 0;

      const session = await SandboxSession.start({
        distro: "alpine",
        netMode: "local",
      });

      try {
        // Wait briefly for guest eth0 DHCP configuration
        const waitEth = await session.exec("/bin/sh", [
          "-c",
          "for i in $(seq 1 40); do ip addr show eth0 2>/dev/null | grep -q '10.0.2.' && exit 0; sleep 0.05; done; exit 1",
        ]);
        expect(waitEth.exitCode).toBe(0);

        // 1. Reaching host 127.0.0.1 via gateway 10.0.2.2 succeeds
        const byIp = await session.exec("/bin/sh", [
          "-c",
          `wget -qO- http://10.0.2.2:${hostPort}/`,
        ]);
        expect(byIp.exitCode).toBe(0);
        expect(byIp.stdout).toBe("hello-from-host-loopback");

        // 2. Reaching host 127.0.0.1 via host.vesyx.local DNS succeeds
        const byName = await session.exec("/bin/sh", [
          "-c",
          `wget -qO- http://host.vesyx.local:${hostPort}/`,
        ]);
        expect(byName.exitCode).toBe(0);
        expect(byName.stdout).toBe("hello-from-host-loopback");

        // 3. External internet IP is strictly refused
        const extIp = await session.exec("/bin/sh", [
          "-c",
          "wget -T 2 -qO- http://1.1.1.1/ 2>&1 || echo BLOCKED_EXT_IP",
        ]);
        expect(extIp.stdout).toContain("BLOCKED_EXT_IP");

        // 4. External DNS lookup is strictly refused
        const extDns = await session.exec("/bin/sh", [
          "-c",
          "nslookup example.com 2>&1 || echo BLOCKED_EXT_DNS",
        ]);
        expect(extDns.stdout).toContain("BLOCKED_EXT_DNS");
      } finally {
        await session.stop();
        await new Promise<void>((resolve) => hostServer.close(() => resolve()));
      }
    },
    30_000,
  );
});
