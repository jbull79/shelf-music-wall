import { rm } from "node:fs/promises";
import { once } from "node:events";
import { createNetworkApi, type NetworkApi } from "./api.js";
import { createDbusNm } from "./dbus.js";
import { createLocalApi } from "./localapi.js";
import { dropPrivileges } from "./privileges.js";
import { listen } from "./server.js";
import { createOffWhenCabled } from "./setting.js";
import { watchStale } from "./stale.js";
import type { Nm } from "./types.js";

/** The network helper: NetworkManager and tailscaled on one side, a Unix socket on the other. */
const socketPath = process.env.SHELF_NETWORK_SOCKET ?? "/run/shelf-net/network.sock";
const uid = Number(process.env.SHELF_NETWORK_UID ?? 1000);
const gid = Number(process.env.SHELF_NETWORK_GID ?? 1000);
const tailscaleSocket = process.env.SHELF_TAILSCALE_SOCKET ?? "/var/run/tailscale/tailscaled.sock";
// On a host bind: the dispatcher (scripts/shelf-wifi-follow-cable) reads it there.
const settingPath = process.env.SHELF_NETWORK_SETTING ?? "/var/lib/shelf-network/wifi-off-when-cabled";

// Root only long enough to own the socket: create it, chown it to the server's uid, mode 0600.
// Requests that arrive before NetworkManager is reached wait on `ready`.
let setApi!: (api: NetworkApi) => void;
const ready = new Promise<NetworkApi>((resolve) => { setApi = resolve; });
const lazy: NetworkApi = {
  status: async () => (await ready).status(),
  scan: async () => (await ready).scan(),
  setWifi: async (on) => (await ready).setWifi(on),
  join: async (s, p) => (await ready).join(s, p),
  forget: async (s) => (await ready).forget(s),
  setOffWhenCabled: async (on) => (await ready).setOffWhenCabled(on),
  tailscale: async (a) => (await ready).tailscale(a),
};
await rm(socketPath, { force: true });
const server = listen(lazy, socketPath);
await once(server, "listening"); // listen() chowns and chmods the socket on this event

// Then never root again, and never on the system bus as root.
try {
  if (dropPrivileges(uid, gid)) console.log(`shelf-network: running as ${uid}:${gid}`);
} catch (e) {
  console.error(`shelf-network: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}

// Unlike Bluetooth, neither half is fatal: a machine with Tailscale and no NetworkManager (or the
// other way about) still has the half it has, and Settings says "Not available" for the rest.
let nm: Nm | null = null;
try {
  nm = await createDbusNm();
} catch (e) {
  console.error(`shelf-network: NetworkManager isn't available on this machine: ${e instanceof Error ? e.message : String(e)}`);
}
// tailscaled is asked on every read, so one started later is found without a restart. One that
// answered and then went (its directory made afresh by a tailscaled restart) restarts this helper,
// which mounts the new directory: see stale.ts. Six reads is half a minute with the fold open.
const tailscaled = watchStale(createLocalApi(tailscaleSocket), {
  after: 6,
  onStale: () => {
    console.error("shelf-network: tailscaled's socket went away; restarting to find the new one");
    // at once: a keep-alive connection would hold a graceful close open, and the server only re-asks
    process.exit(0);
  },
});
setApi(createNetworkApi(nm, tailscaled, createOffWhenCabled(settingPath)));
console.log(`shelf-network listening on ${socketPath}`);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  // Now an ordinary user in a root-owned dir, so the socket may not be removable; the next start
  // (as root) clears it anyway.
  process.on(signal, () => { server.close(() => { void rm(socketPath, { force: true }).catch(() => {}).then(() => process.exit(0)); }); });
}
