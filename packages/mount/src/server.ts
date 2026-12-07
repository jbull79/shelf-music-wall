import { createServer, type Server } from "node:http";
import { chmodSync, chownSync } from "node:fs";
import { mkdir, readdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  credentialsFileContents, isGuest, mountArgs, run, uncPath, validateShare, type ShareSpec,
} from "./cifs.js";

export interface MountRequest extends ShareSpec {
  id: number;
  password: string;
}

/**
 * The privileged half, kept as small as it can be.
 *
 * Mounting needs capabilities the rest of Shelf must never have, so it lives in its own
 * process with its own container and a single job. It listens on a **Unix socket**, not a
 * port: nothing outside the machine can reach it, and there is no network surface to defend.
 *
 * Passwords pass through here and are never stored, never logged, and never put on a command
 * line. They exist as a credentials file with a random name for the duration of one mount and
 * are deleted in a `finally`.
 */
/** How long a mounted share may take to list itself before it counts as dead. */
export const ALIVE_WITHIN_MS = 3_000;

/**
 * Whether the mount at `target` lists, within `ms`. A dead CIFS session does not fail a read, it
 * blocks it until the kernel gives up on the server: 180 s on shelf (2026-10-26), when a
 * deploy recreated this sidecar and its share's old session died with the old container's network.
 * The remount waited out the whole of it. The read itself cannot be cancelled; the answer does not
 * wait for it.
 */
export async function answersWithin(read: (path: string) => Promise<unknown>, target: string, ms = ALIVE_WITHIN_MS): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), ms); });
  try {
    return await Promise.race([read(target).then(() => true, () => false), late]);
  } finally {
    clearTimeout(timer);
  }
}

export function createMountServer(opts: {
  /** Every mount lands under here. A target from outside would point the mounter anywhere. */
  root?: string;
  runImpl?: typeof run;
  credentialsDir?: string;
  /** The /proc/mounts contents. Injectable so the already-mounted paths can be tested. */
  readMounts?: () => Promise<string>;
  /** Whether a mount point is actually readable. Injectable for the same reason. */
  probe?: (target: string) => Promise<boolean>;
}) {
  const root = opts.root ?? "/mnt/shelf";
  const exec = opts.runImpl ?? run;
  const credentialsDir = opts.credentialsDir ?? tmpdir();
  const readMounts = opts.readMounts ?? (() => readFile("/proc/mounts", "utf8").catch(() => ""));
  const isAlive = opts.probe ?? ((target: string): Promise<boolean> => answersWithin((p) => readdir(p), target));
  const mounted = new Map<number, string>();

  const targetFor = (id: number): string => join(root, String(id));

  /**
   * What is mounted at `target` exactly, or null when nothing is.
   *
   * Read from /proc/mounts rather than by running findmnt: `run` returns only stderr by
   * design, so that a command can never echo a password back, and plumbing stdout through it
   * to answer this question would weaken that for no good reason.
   *
   * The comparison is on the mount point being exactly `target`, not a parent -- otherwise
   * every directory looks "mounted" because some filesystem contains it.
   */
  async function mountedSource(target: string): Promise<string | null> {
    const mounts = await readMounts();
    for (const line of mounts.split("\n")) {
      const [source, point] = line.split(" ");
      if (point === target && source !== undefined) return source;
    }
    return null;
  }

  /**
   * Runs `fn` with a credentials file, or with none at all for a guest share.
   *
   * A guest share is the arrangement to prefer: there is no password to write to disk, no
   * window in which a file holds one, and nothing to leak. The credentials path exists for
   * shares that insist on a login, not as the normal case -- so the null is the good outcome,
   * not a missing value.
   */
  async function withCredentials<T>(
    spec: ShareSpec, password: string, fn: (file: string | null) => Promise<T>,
  ): Promise<T> {
    if (isGuest(spec)) return fn(null);

    const file = join(credentialsDir, `.shelf-${randomBytes(8).toString("hex")}`);
    // 0600, and gone before the call returns whatever happens.
    await writeFile(file, credentialsFileContents(spec, password), { mode: 0o600 });
    try {
      return await fn(file);
    } finally {
      await rm(file, { force: true });
    }
  }

  const api = {
    async mount(req: MountRequest): Promise<{ ok: boolean; path?: string; error?: string }> {
      try {
        validateShare(req);
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "invalid share" };
      }

      const target = targetFor(req.id);

      /**
       * Look at /proc/mounts BEFORE touching the path.
       *
       * This ordering matters: if a dead CIFS session is mounted at `target`, then even mkdir
       * or a stat of the path hits that session and fails EHOSTDOWN -- which is exactly the
       * "mkdir '/mnt/shelf/2': host is down" that reconnect kept dying on. Reading /proc/mounts
       * does not touch the mount, so it is safe to do first.
       *
       * Already mounted is success, not failure: a second attempt on a share that mounted
       * perfectly well must not come back "Device or resource busy" while the share sits there
       * readable. But present in /proc/mounts is not the same as working -- a session mounted
       * while the NAS was briefly down stays listed while failing every access -- so a
       * same-share mount is trusted only if it actually reads (isAlive). Anything else, a dead
       * session or a different share, is detached first. Lazy (-l), because a dead `soft`
       * session will not plain-umount.
       */
      const existing = await mountedSource(target);
      if (existing !== null) {
        if (existing === uncPath(req) && await isAlive(target)) {
          mounted.set(req.id, target);
          return { ok: true, path: target };
        }
        await exec("umount", ["-l", target]);
      }

      // Safe now: any dead mount at the path has been detached, so this is an ordinary directory.
      await mkdir(target, { recursive: true });

      const result = await withCredentials(req, req.password, (file) =>
        exec("mount", mountArgs(req, target, file)));

      if (!result.ok) return { ok: false, error: result.error ?? "mount failed" };
      mounted.set(req.id, target);
      return { ok: true, path: target };
    },

    async unmount(id: number): Promise<{ ok: boolean; error?: string }> {
      let result = await exec("umount", [targetFor(id)]);
      // A dead `soft` session, or a mount something still holds, will not plain-umount; lazy
      // detaches it so a source can always be let go rather than wedging.
      if (!result.ok) result = await exec("umount", ["-l", targetFor(id)]);
      if (result.ok) mounted.delete(id);
      return result.ok ? { ok: true } : { ok: false, error: result.error ?? "unmount failed" };
    },

    /**
     * Lets every share under the root go, for a stop: while the network is still there, so none
     * outlives its connection and holds up a power-off. Read from /proc/mounts rather than
     * `mounted`, which a restart empties; the server mounts them again when this comes back.
     */
    async unmountAll(): Promise<void> {
      const points = (await readMounts()).split("\n").map((l) => l.split(" ")[1])
        .filter((p): p is string => p !== undefined && p.startsWith(`${root}/`));
      for (const target of points) {
        if (!(await exec("umount", [target])).ok) await exec("umount", ["-l", target]);
      }
      mounted.clear();
    },

    /**
     * Mounts, looks, unmounts. Used by the settings panel before a share is saved, so someone
     * finds out their password is wrong while they are still looking at the form.
     */
    /**
     * Mounts, looks, and puts everything back.
     *
     * The probe id is negative so it can never collide with a real source's, and the
     * directory is removed afterwards -- an earlier version left a `-1` folder sitting in the
     * mount root after every test anyone ran.
     */
    async test(req: Omit<MountRequest, "id">): Promise<{ ok: boolean; error?: string }> {
      const probeId = -1;
      const target = targetFor(probeId);
      try {
        const result = await api.mount({ ...req, id: probeId });
        if (!result.ok) return { ok: false, ...(result.error ? { error: result.error } : {}) };
        // unmount() forgets the probe only once it has let go; one that will not stays listed.
        await api.unmount(probeId);
        return { ok: true };
      } finally {
        // Never recursive: if the share is somehow still mounted here, rmdir fails (EBUSY or
        // ENOTEMPTY) instead of walking into the share and deleting the library.
        await rmdir(target).catch(() => undefined);
      }
    },

    status(): { mounts: { id: number; path: string }[] } {
      return { mounts: [...mounted].map(([id, path]) => ({ id, path })) };
    },

    describe(spec: ShareSpec): string { return uncPath(spec); },
  };

  return api;
}

/** The socket wrapper. Kept apart from the logic above so the logic can be tested without one. */
/**
 * The uid allowed to talk to the sidecar: the server container's, which is `node` in the
 * production image. Configurable because a deployment is free to run the server as somebody
 * else, and hardcoding it would fail as an EACCES with no explanation.
 */
const CLIENT_UID = Number(process.env.SHELF_MOUNT_CLIENT_UID ?? 1000);

export function listen(api: ReturnType<typeof createMountServer>, socketPath: string): Server {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      void (async () => {
        const send = (code: number, body: unknown): void => {
          res.writeHead(code, { "content-type": "application/json" });
          res.end(JSON.stringify(body));
        };
        try {
          const body = chunks.length > 0
            ? (JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>)
            : {};
          if (req.url === "/mount") return send(200, await api.mount(body as unknown as MountRequest));
          if (req.url === "/unmount") return send(200, await api.unmount(Number(body.id)));
          if (req.url === "/test") return send(200, await api.test(body as unknown as MountRequest));
          if (req.url === "/status") return send(200, api.status());
          return send(404, { error: "unknown route" });
        } catch (e) {
          // Never echo the request back: it contains a password.
          return send(400, { error: e instanceof Error ? e.message : "bad request" });
        }
      })();
    });
  });
  /**
   * Who may ask this process to mount things.
   *
   * The socket is the entire trust boundary of a container holding CAP_SYS_ADMIN: anything
   * that can connect can mount an arbitrary share as root. Left to the umask it was 0755 --
   * owned by root, no write for anyone else -- and connecting to a Unix socket needs write,
   * so the server was refused with EACCES and the settings form reported that it could not
   * reach the NAS. It had never tried.
   *
   * Set explicitly instead of relying on a umask: owned by the client uid, mode 0600. That
   * both lets the server in and keeps everything else out, which is the property this
   * boundary was always supposed to have and never actually asserted.
   */
  server.once("listening", () => {
    try {
      chownSync(socketPath, CLIENT_UID, CLIENT_UID);
      chmodSync(socketPath, 0o600);
    } catch (e) {
      // Loud, and fatal in effect: a socket nobody can reach is a sidecar that does nothing,
      // and silence here is what made this take an afternoon to find.
      console.error(`could not set permissions on ${socketPath}:`, e);
    }
  });
  server.listen(socketPath);
  return server;
}
