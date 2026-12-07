import net from "node:net";
export class NetworkConfigError extends Error {
    constructor(message) {
        super(message);
        this.name = "NetworkConfigError";
    }
}
const NAME_RE = /^[a-z](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
const MAX_SERVICES = 200;
const MAX_RULES = 1024;
const RESERVED_NAMES = new Set(["host", "gateway", "dns", "sshell"]);
function fail(path, msg) {
    throw new NetworkConfigError(`${path}: ${msg}`);
}
function isObject(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}
function checkKeys(path, obj, allowed) {
    for (const key of Object.keys(obj)) {
        if (!allowed.includes(key)) {
            fail(path, `unknown field ${JSON.stringify(key)} (allowed: ${allowed.join(", ")})`);
        }
    }
}
function parseName(path, v, kind) {
    if (typeof v !== "string" || !NAME_RE.test(v)) {
        fail(path, `invalid ${kind} name ${JSON.stringify(v)} (lowercase letters, digits and '-', starting with a letter)`);
    }
    return v;
}
function parsePort(path, v, allowZero = false) {
    const min = allowZero ? 0 : 1;
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > 65535) {
        fail(path, `invalid TCP port ${JSON.stringify(v)} (expected an integer ${min}-65535)`);
    }
    return v;
}
function parsePorts(path, v) {
    if (!Array.isArray(v) || v.length === 0) {
        fail(path, "expected a non-empty array of TCP ports");
    }
    return [...new Set(v.map((p, i) => parsePort(`${path}[${i}]`, p)))];
}
export function ipToInt(ip) {
    const parts = ip.split(".").map(Number);
    return (((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>>
        0);
}
export function intToIp(n) {
    return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}
/** Parse an IPv4 CIDR such as "203.0.113.8/32" (a bare address means /32). */
export function parseCidr(raw) {
    const [ip, bitsRaw, extra] = raw.split("/");
    if (!ip || !net.isIPv4(ip) || extra !== undefined) {
        throw new Error(`invalid IPv4 CIDR ${JSON.stringify(raw)}`);
    }
    if (bitsRaw !== undefined && !/^\d{1,2}$/.test(bitsRaw)) {
        throw new Error(`invalid IPv4 CIDR ${JSON.stringify(raw)}`);
    }
    const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
    if (bits > 32)
        throw new Error(`invalid IPv4 CIDR ${JSON.stringify(raw)}`);
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    const base = (ipToInt(ip) & mask) >>> 0;
    return { base, mask, text: `${intToIp(base)}/${bits}` };
}
export function cidrContains(cidr, ip) {
    return net.isIPv4(ip) && ((ipToInt(ip) & cidr.mask) >>> 0) === cidr.base;
}
const DNS_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
function parseEgressSelector(path, v) {
    if (!isObject(v))
        fail(path, "expected a selector object");
    const keys = Object.keys(v);
    if (keys.length !== 1) {
        fail(path, 'expected exactly one of "service", "host", "cidr", "dns"');
    }
    const key = keys[0];
    const val = v[key];
    switch (key) {
        case "service":
            return { service: parseName(`${path}.service`, val, "service") };
        case "host":
            if (val !== true)
                fail(`${path}.host`, "must be true");
            return { host: true };
        case "cidr":
            if (typeof val !== "string")
                fail(`${path}.cidr`, "expected a string");
            try {
                return { cidr: parseCidr(val).text };
            }
            catch (err) {
                fail(`${path}.cidr`, err.message);
            }
        // eslint-disable-next-line no-fallthrough
        case "dns": {
            if (typeof val !== "string")
                fail(`${path}.dns`, "expected a string");
            const name = val.toLowerCase().replace(/\.$/, "");
            if (!DNS_RE.test(name) || name.endsWith(".internal")) {
                fail(`${path}.dns`, `invalid external DNS name ${JSON.stringify(val)} (exact public names only, no wildcards)`);
            }
            return { dns: name };
        }
        default:
            fail(path, `unknown selector ${JSON.stringify(key)}`);
    }
}
function parseIngressSelector(path, v) {
    if (!isObject(v))
        fail(path, "expected a selector object");
    const keys = Object.keys(v);
    if (keys.length !== 1 || (keys[0] !== "service" && keys[0] !== "host")) {
        fail(path, 'ingress selectors must be exactly one of "service" or "host"');
    }
    if (keys[0] === "host") {
        if (v.host !== true)
            fail(`${path}.host`, "must be true");
        return { host: true };
    }
    return { service: parseName(`${path}.service`, v.service, "service") };
}
function parseAccess(path, v) {
    if (v === undefined)
        return {};
    if (!isObject(v))
        fail(path, "expected an object");
    checkKeys(path, v, ["ingress", "egress"]);
    const out = {};
    if (v.ingress !== undefined) {
        if (!Array.isArray(v.ingress))
            fail(`${path}.ingress`, "expected an array");
        if (v.ingress.length > MAX_RULES)
            fail(`${path}.ingress`, "too many rules");
        out.ingress = v.ingress.map((r, i) => {
            const p = `${path}.ingress[${i}]`;
            if (!isObject(r))
                fail(p, "expected { from, tcp }");
            checkKeys(p, r, ["from", "tcp"]);
            return {
                from: parseIngressSelector(`${p}.from`, r.from),
                tcp: parsePorts(`${p}.tcp`, r.tcp),
            };
        });
    }
    if (v.egress !== undefined) {
        if (!Array.isArray(v.egress))
            fail(`${path}.egress`, "expected an array");
        if (v.egress.length > MAX_RULES)
            fail(`${path}.egress`, "too many rules");
        out.egress = v.egress.map((r, i) => {
            const p = `${path}.egress[${i}]`;
            if (!isObject(r))
                fail(p, "expected { to, tcp }");
            checkKeys(p, r, ["to", "tcp"]);
            return {
                to: parseEgressSelector(`${p}.to`, r.to),
                tcp: parsePorts(`${p}.tcp`, r.tcp),
            };
        });
    }
    return out;
}
function shellQuote(s) {
    return /^[A-Za-z0-9_./:=@%+-]+$/.test(s)
        ? s
        : `'${s.replace(/'/g, `'\\''`)}'`;
}
function parseService(name, v, networkNames) {
    const path = `services.${name}`;
    if (!isObject(v))
        fail(path, "expected an object");
    checkKeys(path, v, [
        "distro",
        "networks",
        "command",
        "mount",
        "cpus",
        "memory",
        "env",
        "egress",
        "hostServices",
        "publish",
        "access",
    ]);
    const distro = v.distro ?? "alpine";
    if (distro !== "alpine" && distro !== "debian") {
        fail(`${path}.distro`, 'expected "alpine" or "debian"');
    }
    if (v.networks !== undefined && !Array.isArray(v.networks)) {
        fail(`${path}.networks`, "expected an array of network names");
    }
    const networks = (v.networks ?? []).map((n, i) => {
        const netName = parseName(`${path}.networks[${i}]`, n, "network");
        if (!networkNames.has(netName)) {
            fail(`${path}.networks[${i}]`, `unknown network ${JSON.stringify(netName)}`);
        }
        return netName;
    });
    if (new Set(networks).size !== networks.length) {
        fail(`${path}.networks`, "duplicate network membership");
    }
    let command;
    if (v.command !== undefined) {
        if (typeof v.command === "string") {
            command = v.command;
        }
        else if (Array.isArray(v.command) &&
            v.command.length > 0 &&
            v.command.every((c) => typeof c === "string")) {
            command = v.command.map(shellQuote).join(" ");
        }
        else {
            fail(`${path}.command`, "expected a string or an array of strings");
        }
    }
    if (v.mount !== undefined && typeof v.mount !== "string") {
        fail(`${path}.mount`, "expected a host directory path");
    }
    if (v.cpus !== undefined &&
        (typeof v.cpus !== "number" || !Number.isInteger(v.cpus))) {
        fail(`${path}.cpus`, "expected an integer");
    }
    if (v.memory !== undefined &&
        typeof v.memory !== "string" &&
        typeof v.memory !== "number") {
        fail(`${path}.memory`, 'expected a size such as 512 or "1g"');
    }
    const env = {};
    if (v.env !== undefined) {
        if (!isObject(v.env))
            fail(`${path}.env`, "expected an object of strings");
        for (const [k, val] of Object.entries(v.env)) {
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || typeof val !== "string") {
                fail(`${path}.env.${k}`, "expected a valid variable name with a string value");
            }
            env[k] = val;
        }
    }
    const egress = v.egress ?? "full";
    if (egress !== "full" && egress !== "internet" && egress !== "none") {
        fail(`${path}.egress`, 'expected "full", "internet" or "none"');
    }
    let hostServices = [];
    if (v.hostServices !== undefined) {
        if (!Array.isArray(v.hostServices)) {
            fail(`${path}.hostServices`, "expected an array of ports");
        }
        hostServices = [
            ...new Set(v.hostServices.map((p, i) => parsePort(`${path}.hostServices[${i}]`, p))),
        ];
    }
    let publish = [];
    if (v.publish !== undefined) {
        if (!Array.isArray(v.publish))
            fail(`${path}.publish`, "expected an array");
        publish = v.publish.map((p, i) => {
            const pp = `${path}.publish[${i}]`;
            if (!isObject(p))
                fail(pp, "expected { hostPort, guestPort }");
            checkKeys(pp, p, ["hostPort", "guestPort"]);
            return {
                hostPort: parsePort(`${pp}.hostPort`, p.hostPort, true),
                guestPort: parsePort(`${pp}.guestPort`, p.guestPort),
            };
        });
    }
    return {
        distro,
        networks,
        ...(command !== undefined ? { command } : {}),
        ...(v.mount !== undefined ? { mount: v.mount } : {}),
        ...(v.cpus !== undefined ? { cpus: v.cpus } : {}),
        ...(v.memory !== undefined ? { memory: v.memory } : {}),
        env,
        egress,
        hostServices,
        publish,
        access: parseAccess(`${path}.access`, v.access),
    };
}
/**
 * Parse and strictly validate a network manifest (`sshell.network.json`).
 * Unknown fields, dangling references, and ambiguous rules are rejected
 * before any VM boots.
 */
export function parseNetworkConfig(input) {
    if (typeof input === "string") {
        try {
            input = JSON.parse(input);
        }
        catch (err) {
            throw new NetworkConfigError(`invalid JSON: ${err.message}`);
        }
    }
    if (!isObject(input))
        fail("(root)", "expected a JSON object");
    checkKeys("(root)", input, ["$schema", "version", "networks", "services"]);
    if (input.version !== 1)
        fail("version", "expected 1");
    const rawNetworks = input.networks ?? {};
    if (!isObject(rawNetworks))
        fail("networks", "expected an object");
    const networkNames = new Set();
    for (const n of Object.keys(rawNetworks)) {
        parseName(`networks.${n}`, n, "network");
        networkNames.add(n);
    }
    if (!isObject(input.services) || Object.keys(input.services).length === 0) {
        fail("services", "expected at least one service");
    }
    const serviceNames = Object.keys(input.services);
    if (serviceNames.length > MAX_SERVICES) {
        fail("services", `too many services (max ${MAX_SERVICES})`);
    }
    for (const s of serviceNames) {
        parseName(`services.${s}`, s, "service");
        if (RESERVED_NAMES.has(s)) {
            fail(`services.${s}`, `"${s}" is a reserved name`);
        }
        if (networkNames.has(s)) {
            fail(`services.${s}`, "a service and a network cannot share a name");
        }
    }
    const services = {};
    for (const s of serviceNames) {
        services[s] = parseService(s, input.services[s], networkNames);
    }
    const networks = {};
    for (const n of networkNames) {
        const path = `networks.${n}`;
        const def = rawNetworks[n] ?? {};
        if (!isObject(def))
            fail(path, "expected an object");
        checkKeys(path, def, ["connections"]);
        const members = new Set(serviceNames.filter((s) => services[s].networks.includes(n)));
        if (def.connections === undefined) {
            networks[n] = {};
            continue;
        }
        if (!Array.isArray(def.connections)) {
            fail(`${path}.connections`, "expected an array");
        }
        if (def.connections.length > MAX_RULES) {
            fail(`${path}.connections`, "too many rules");
        }
        networks[n] = {
            connections: def.connections.map((c, i) => {
                const p = `${path}.connections[${i}]`;
                if (!isObject(c))
                    fail(p, "expected { from, to, tcp }");
                checkKeys(p, c, ["from", "to", "tcp"]);
                const from = parseName(`${p}.from`, c.from, "service");
                const to = parseName(`${p}.to`, c.to, "service");
                for (const [field, svc] of [
                    ["from", from],
                    ["to", to],
                ]) {
                    if (!members.has(svc)) {
                        fail(`${p}.${field}`, `${JSON.stringify(svc)} is not a member of network ${JSON.stringify(n)}`);
                    }
                }
                if (from === to)
                    fail(p, "from and to must differ");
                return { from, to, tcp: parsePorts(`${p}.tcp`, c.tcp) };
            }),
        };
    }
    for (const [name, svc] of Object.entries(services)) {
        const refs = [];
        svc.access.ingress?.forEach((r, i) => {
            if ("service" in r.from) {
                refs.push([
                    `services.${name}.access.ingress[${i}].from.service`,
                    r.from.service,
                ]);
            }
        });
        svc.access.egress?.forEach((r, i) => {
            if ("service" in r.to) {
                refs.push([
                    `services.${name}.access.egress[${i}].to.service`,
                    r.to.service,
                ]);
            }
        });
        for (const [p, ref] of refs) {
            if (!services[ref])
                fail(p, `unknown service ${JSON.stringify(ref)}`);
            if (ref === name)
                fail(p, "a service cannot reference itself");
        }
        for (const [i, pub] of svc.publish.entries()) {
            const ingress = svc.access.ingress;
            if (ingress &&
                !ingress.some((r) => "host" in r.from && r.tcp.includes(pub.guestPort))) {
                fail(`services.${name}.publish[${i}]`, `guest port ${pub.guestPort} is published but access.ingress has no { "from": { "host": true }, "tcp": [${pub.guestPort}] } rule`);
            }
        }
    }
    const hostPorts = new Map();
    for (const [name, svc] of Object.entries(services)) {
        for (const pub of svc.publish) {
            if (pub.hostPort === 0)
                continue;
            const prev = hostPorts.get(pub.hostPort);
            if (prev) {
                fail(`services.${name}.publish`, `host port ${pub.hostPort} is already published by ${prev}`);
            }
            hostPorts.set(pub.hostPort, name);
        }
    }
    return { version: 1, networks, services };
}
//# sourceMappingURL=config.js.map