import { promises as dnsPromises } from "node:dns";
import { isIP } from "node:net";

/**
 * Refusing to make requests to our own network on someone else's behalf.
 *
 * A station URL is the one address in Shelf that a person supplies and the server then
 * connects to (spec §7.6). That exception is for listening to a stream on the internet. It is
 * not for `http://192.168.1.1/admin`, or a cloud metadata endpoint, or anything else inside
 * the house -- and the server sits on a home LAN where those are reachable and unauthenticated.
 *
 * This is why a typed station is never probed when it is saved: the check belongs at the
 * moment of connection, once, rather than being scattered over every caller.
 *
 * **What this does not stop:** a name that resolves to a public address here and a private one
 * a moment later (DNS rebinding). Closing that needs the connection pinned to the address that
 * was checked, which Node's fetch will not do. It raises the cost of the attack considerably
 * and is worth having; it is not a complete answer, and should not be described as one.
 */

/** Anything not routable on the public internet, or routable somewhere we should not go. */
function isPrivateV4(ip: string): boolean {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;              // link-local, and cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0) return true;                // IETF protocol assignments
  if (a === 100 && b >= 64 && b <= 127) return true;    // carrier-grade NAT
  if (a >= 224) return true;                            // multicast and reserved
  return false;
}

function isPrivateV6(ip: string): boolean {
  const lower = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (lower === "::1" || lower === "::") return true;
  if (lower.startsWith("fe80")) return true;            // link-local
  if (/^f[cd]/.test(lower)) return true;                // unique local
  // ::ffff:10.0.0.1 and friends -- a v4 address wearing a v6 hat.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped) return isPrivateV4(mapped[1]!);
  return false;
}

export function isPrivateAddress(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return isPrivateV4(ip);
  if (version === 6) return isPrivateV6(ip);
  return true;
}

export class BlockedAddressError extends Error {
  constructor(readonly host: string) {
    // Deliberately vague to the caller: which internal addresses exist is not something an
    // error message should confirm.
    super("that address is not one this server will connect to");
    this.name = "BlockedAddressError";
  }
}

/**
 * Throws unless every address this host resolves to is on the public internet.
 *
 * Every address, not the first: a name resolving to one public and one private address would
 * otherwise be a way through, since which one gets connected to is not ours to choose.
 */
export async function assertPublicHost(
  url: string,
  lookup: (host: string) => Promise<{ address: string }[]> =
    (host) => dnsPromises.lookup(host, { all: true }),
): Promise<void> {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    throw new BlockedAddressError(url);
  }

  const literal = host.replace(/^\[|\]$/g, "");
  if (isIP(literal) !== 0) {
    if (isPrivateAddress(literal)) throw new BlockedAddressError(host);
    return;
  }

  let addresses: { address: string }[];
  try {
    addresses = await lookup(host);
  } catch {
    throw new BlockedAddressError(host);
  }

  if (addresses.length === 0) throw new BlockedAddressError(host);
  for (const { address } of addresses) {
    if (isPrivateAddress(address)) throw new BlockedAddressError(host);
  }
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * fetch, but the outbound guard is re-applied to every redirect hop rather than only the first.
 *
 * Node's fetch with `redirect: "follow"` checks nothing on a 3xx `Location`, so a URL that passed
 * `assertHost` can answer `302 http://192.168.1.1/admin` and the server follows it -- the guard
 * bypassed by one hop. This makes each hop explicit: `redirect: "manual"`, `assertHost` before
 * every request, and a hop cap so a redirect loop cannot spin. Refusing up front (throwing) rather
 * than checking the response after the fact is what a proxy holding a long-lived connection wants.
 */
export async function guardedFetch(
  url: string,
  init: RequestInit,
  opts: { doFetch?: typeof fetch; assertHost?: (u: string) => Promise<void>; maxHops?: number } = {},
): Promise<Response> {
  const doFetch = opts.doFetch ?? fetch;
  const assertHost = opts.assertHost ?? assertPublicHost;
  const maxHops = opts.maxHops ?? 5;

  let current = url;
  for (let hop = 0; ; hop++) {
    await assertHost(current);
    const res = await doFetch(current, { ...init, redirect: "manual" });
    if (!REDIRECT_STATUSES.has(res.status)) return res;
    const location = res.headers.get("location");
    if (location === null) return res;                 // a 3xx naming nowhere: hand it back
    if (hop >= maxHops) throw new BlockedAddressError(current);
    void res.body?.cancel?.();                          // drop the redirect body before the next hop
    current = new URL(location, current).toString();    // resolve relative Locations against the hop
  }
}
