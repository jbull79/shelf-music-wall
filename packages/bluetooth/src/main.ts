import { rm } from "node:fs/promises";
import { once } from "node:events";
import { createBluetoothApi, type BluetoothApi } from "./api.js";
import { createDbusBluez } from "./dbus.js";
import { dropPrivileges } from "./privileges.js";
import { listen } from "./server.js";

/** The Bluetooth helper: BlueZ on one side, a Unix socket on the other, nothing else. */
const socketPath = process.env.SHELF_BLUETOOTH_SOCKET ?? "/run/shelf-bt/bluetooth.sock";
const uid = Number(process.env.SHELF_BLUETOOTH_UID ?? 1000);
const gid = Number(process.env.SHELF_BLUETOOTH_GID ?? 1000);

// Root only long enough to own the socket: create it, chown it to the server's uid, mode 0600.
// Requests that arrive before BlueZ is connected wait on `ready`.
let setApi!: (api: BluetoothApi) => void;
const ready = new Promise<BluetoothApi>((resolve) => { setApi = resolve; });
const lazy: BluetoothApi = {
  status: async () => (await ready).status(),
  scan: async () => (await ready).scan(),
  pair: async (a) => (await ready).pair(a),
  connect: async (a) => (await ready).connect(a),
  disconnect: async (a) => (await ready).disconnect(a),
  forget: async (a) => (await ready).forget(a),
};
await rm(socketPath, { force: true });
const server = listen(lazy, socketPath);
await once(server, "listening"); // listen() chowns and chmods the socket on this event

// Then never root again, and never on the system bus as root.
try {
  if (dropPrivileges(uid, gid)) console.log(`shelf-bluetooth: running as ${uid}:${gid}`);
} catch (e) {
  console.error(`shelf-bluetooth: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}

let bluez;
try {
  bluez = await createDbusBluez();
  // Power on at start: shelf's adapter was off at boot despite AutoEnable=true.
  await bluez.powerOn().catch((e: unknown) => console.error("bluetooth: could not power the adapter on:", e));
} catch (e) {
  console.error(`shelf-bluetooth: Bluetooth isn't available on this machine: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}
setApi(createBluetoothApi(bluez));
console.log(`shelf-bluetooth listening on ${socketPath}`);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  // Now an ordinary user in a root-owned dir, so the socket may not be removable; the next start
  // (as root) clears it anyway.
  process.on(signal, () => { server.close(() => { void rm(socketPath, { force: true }).catch(() => {}).then(() => process.exit(0)); }); });
}
