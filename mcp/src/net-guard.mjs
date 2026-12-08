// Addresses an agent may never make OpenLMS fetch: loopback (Canvas, Postgres,
// Redis and the agent runtime all listen there), private networks, link-local
// (cloud metadata), CGNAT, multicast and reserved ranges.
import dns from "node:dns";
import net from "node:net";

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
]) {
  blocked.addSubnet(address, prefix, "ipv4");
}
for (const [address, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
  ["64:ff9b::", 96],
  ["2002::", 16],
]) {
  blocked.addSubnet(address, prefix, "ipv6");
}

/** True for any address an agent must not reach (IPv4-mapped IPv6 included). */
export function isPrivateAddress(address) {
  const family = net.isIP(address);
  if (family === 4) return blocked.check(address, "ipv4");
  if (family !== 6) return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return blocked.check(mapped[1], "ipv4");
  return blocked.check(address, "ipv6");
}

const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".lan"];

/** Hostnames refused before any DNS lookup. */
export function isLocalHostname(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (host === "localhost" || LOCAL_SUFFIXES.some((s) => host.endsWith(s))) return true;
  if (net.isIP(host)) return isPrivateAddress(host);
  return !host.includes(".");
}

/**
 * Why this URL may not be fetched, or null. Resolves the host and refuses it
 * if any address is private, so a public name pointing at 127.0.0.1 fails too.
 */
export async function urlViolation(raw, { lookup = dns.promises.lookup } = {}) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return `not a valid URL: ${raw}`;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return `only http and https URLs can be fetched: ${raw}`;
  if (url.username || url.password) return "URLs with credentials are not allowed";
  if (isLocalHostname(url.hostname)) return `${url.hostname} is a local or private address`;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host)) return null;
  let addresses;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch (error) {
    return `cannot resolve ${host}: ${error.code || error.message}`;
  }
  const bad = addresses.find((a) => isPrivateAddress(a.address));
  return bad ? `${host} resolves to a private address (${bad.address})` : null;
}

/**
 * A dns.lookup replacement for http(s).request that refuses private answers,
 * so the address actually connected to is the one that was checked (no DNS
 * rebinding between the check and the connect).
 */
export function guardedLookup(hostname, options, callback) {
  const opts = typeof options === "function" ? {} : options || {};
  const cb = typeof options === "function" ? options : callback;
  dns.lookup(hostname, { ...opts, all: true, verbatim: true }, (error, addresses) => {
    if (error) return cb(error);
    const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: net.isIP(addresses) }];
    const bad = list.find((a) => isPrivateAddress(a.address));
    if (bad || !list.length) {
      const err = new Error(`${hostname} resolves to a private address`);
      err.code = "EPRIVATE";
      return cb(err);
    }
    if (opts.all) return cb(null, list);
    return cb(null, list[0].address, list[0].family);
  });
}
