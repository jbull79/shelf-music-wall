import { existsSync, readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";

/**
 * The address a speaker can reach this server on.
 *
 * A Sonos does not stream *through* us: it is handed a URL and fetches it itself, from its own
 * place on the network. So every address that works for a browser on this machine is useless
 * here — `localhost` and `127.0.0.1` resolve, on the speaker, to the speaker.
 *
 * There is no way to ask "what address can *that* device reach *me* on" without talking to it,
 * so this picks the machine's own LAN address and lets the deployment override it. A Pi with
 * one network interface, which is the appliance this is built for, has exactly one answer.
 */

/** Loopback and link-local: routable from here, meaningless from anywhere else. */
function usable(address: string, family: string | number, internal: boolean): boolean {
  if (internal) return false;
  // Node reports the family as "IPv4" on modern versions and 4 on older ones.
  if (family !== "IPv4" && family !== 4) return false;
  // 169.254/16 is what an interface gives itself when DHCP failed. It is not a LAN address.
  return !address.startsWith("169.254.");
}

/**
 * Interfaces no speaker can reach us through: Docker's bridges and veths, VPN tunnels (Tailscale
 * included -- a Sonos is not on the tailnet), and the Mac's VM bridges. With host networking they
 * are all visible, and br-… and docker0 sort before eth0: in the seconds after the cable is pulled
 * with Wi-Fi held off there is no default route, and a Sonos was handed 172.18.0.1 (review 1).
 */
const VIRTUAL = /^(docker|br-|veth|virbr|bridge|tailscale|tun|tap|utun|wg|zt|lo)/;

/**
 * The first non-internal IPv4 address, or null when there is none.
 *
 * Sorted by interface name so the choice is stable across restarts rather than depending on
 * the order the OS happens to enumerate: a saved Sonos destination that silently starts
 * pointing at a different interface would be a maddening thing to debug.
 */
export function lanAddress(
  interfaces: NodeJS.Dict<{ address: string; family: string | number; internal: boolean }[]>
  = networkInterfaces(),
): string | null {
  for (const name of Object.keys(interfaces).sort().filter((n) => !VIRTUAL.test(n))) {
    for (const entry of interfaces[name] ?? []) {
      if (usable(entry.address, entry.family, entry.internal)) return entry.address;
    }
  }
  return null;
}

/**
 * Inside a container, our own interfaces are a lie.
 *
 * This was found on the Pi, not in a test: the guess returned `172.18.0.4`, the address of the
 * Docker bridge, which is a perfectly good non-internal IPv4 and completely unreachable from a
 * speaker on the LAN. There is no way to tell a bridge address from a real one by looking at
 * it — 172.16/12 is legitimate private space — so the honest move is to stop guessing entirely
 * when we can see that the guess cannot be right.
 */
export function inContainer(): boolean {
  return existsSync("/.dockerenv");
}

/**
 * Where to tell a speaker to fetch from.
 *
 * An explicit setting always wins — a deployment behind a router, or one where the guess picks
 * the wrong interface, needs to be able to say. Null when there is nothing honest to offer: a
 * machine with no LAN address, or a container, where every address we can see belongs to a
 * private bridge the speaker cannot route to. Null means Sonos destinations are not offered,
 * which is far better than offering one that fails silently at the speaker.
 */
export function mediaBaseUrl(
  explicit: string, port: number, address = lanAddress(), contained = inContainer(),
): string | null {
  const set = explicit.trim();
  if (set !== "") return set.replace(/\/$/, "");
  if (contained) return null;
  return address === null ? null : `http://${address}:${port}`;
}

type Interfaces = NodeJS.Dict<{ address: string; family: string | number; internal: boolean }[]>;

/** RTF_UP in /proc/net/route's Flags. */
const ROUTE_UP = 0x1;

/**
 * The interface carrying the default route, from /proc/net/route: the lowest-metric route to
 * 0.0.0.0 that is up. With the cable in that is eth0 (metric 100, install.sh step 7); pulled, it
 * is wlan0 (600). Null when there is no default route.
 */
export function defaultRouteInterface(table: string): string | null {
  let best: { iface: string; metric: number } | null = null;
  for (const line of table.split("\n").slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 7 || f[1] !== "00000000") continue;
    if ((parseInt(f[3]!, 16) & ROUTE_UP) === 0) continue;
    // a tunnel's default route (a Tailscale exit node, a VPN) is not one a speaker can follow
    if (VIRTUAL.test(f[0]!)) continue;
    const metric = Number(f[6]);
    if (!best || metric < best.metric) best = { iface: f[0]!, metric };
  }
  return best?.iface ?? null;
}

/**
 * The address on the live link: the default route's interface's IPv4. A network with no default
 * route (a LAN that reaches nothing beyond itself) falls back to the first LAN address, as before.
 */
export function routeAddress(table: string, interfaces: Interfaces = networkInterfaces()): string | null {
  const live = defaultRouteInterface(table);
  if (live) {
    const entry = (interfaces[live] ?? []).find((e) => usable(e.address, e.family, e.internal));
    if (entry) return entry.address;
  }
  return lanAddress(interfaces);
}

/**
 * How to read the live address on this machine. In a container the interfaces are a bridge's,
 * unless the container shares the host's network (the Pi's server does: compose.pi.yml), when
 * they and the routing table are the machine's own. Where /proc/net/route cannot be read (a
 * Mac) the first LAN address is the answer, as it always was.
 */
export function liveAddress(o: {
  hostNetwork: boolean;
  contained?: boolean;
  readRoute?: () => string;
  interfaces?: () => Interfaces;
}): () => string | null {
  const contained = o.contained ?? inContainer();
  const readRoute = o.readRoute ?? (() => readFileSync("/proc/net/route", "utf8"));
  const interfaces = o.interfaces ?? (() => networkInterfaces());
  return () => {
    if (contained && !o.hostNetwork) return null;
    let table = "";
    try { table = readRoute(); } catch { /* no /proc: the first LAN address below */ }
    return routeAddress(table, interfaces());
  };
}

export interface LiveMediaBase {
  /** Where a speaker should fetch from now; null when there is nothing honest to offer. */
  current(): string | null;
  /** Read the address again; tells `onChange` if it moved. */
  check(): void;
  start(): void;
  stop(): void;
}

/**
 * The media base URL, following the live link (spec goal 5): pull the cable and the Pi is reached
 * at its Wi-Fi address instead, so a Sonos must be told the new one. Re-read every few seconds --
 * the read is a small file and the interface list, so polling is cheaper than watching anything.
 * An explicit SHELF_MEDIA_BASE_URL still wins and never moves: it is for odd networks only.
 */
export function createLiveMediaBase(o: {
  explicit: string;
  port: number;
  read: () => string | null;
  onChange?: (url: string | null) => void;
  intervalMs?: number;
}): LiveMediaBase {
  const fixed = o.explicit.trim() !== "";
  const work = (): string | null => mediaBaseUrl(o.explicit, o.port, o.read(), false);
  let now = work();
  let timer: ReturnType<typeof setInterval> | null = null;
  const check = (): void => {
    if (fixed) return;
    const next = work();
    if (next === now) return;
    now = next;
    o.onChange?.(next);
  };
  return {
    current: () => now,
    check,
    start() {
      if (timer || fixed) return;
      timer = setInterval(check, o.intervalMs ?? 5000);
      timer.unref?.();
    },
    stop() { if (timer) clearInterval(timer); timer = null; },
  };
}
