import { rm } from "node:fs/promises";
import { createMountServer, listen } from "./server.js";

/**
 * The privileged sidecar. Runs alone, does one thing, and is reachable only over a Unix
 * socket -- there is no port and nothing off the machine can talk to it.
 */
const socketPath = process.env.SHELF_MOUNT_SOCKET ?? "/run/shelf-mount/mount.sock";
const root = process.env.SHELF_MOUNT_ROOT ?? "/mnt/shelf";

// A socket left behind by a previous run would stop this one binding.
await rm(socketPath, { force: true });

const api = createMountServer({ root });
const server = listen(api, socketPath);
console.log(`shelf-mount listening on ${socketPath}`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    // The shares go first, while the network is still up (server.ts unmountAll).
    server.close(() => {
      void api.unmountAll().catch(() => undefined)
        .then(() => rm(socketPath, { force: true })).then(() => process.exit(0));
    });
  });
}
