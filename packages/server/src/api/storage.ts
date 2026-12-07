import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { createSources } from "../storage/sources.js";
import type { MountClient } from "../storage/client.js";
import type { SecretBox } from "../storage/secretbox.js";
import { createShareAddresses } from "../storage/addresses.js";
import { hostInUse } from "../storage/sources.js";
import type { Database } from "better-sqlite3";
import { markNewLibrary } from "../catalog/newLibrary.js";

export interface StorageDeps {
  sources: ReturnType<typeof createSources>;
  /** Absent until the sidecar is running, which is a Pi concern. Shares cannot be added without it. */
  mount?: MountClient;
  /**
   * Encrypts a share's password for storage, so it can be brought back on boot. Absent leaves
   * the old behaviour intact: nothing is stored, and a reconnect needs the password re-typed.
   */
  secretBox?: SecretBox;
  /** Where a new library's summary is left pending (catalog/newLibrary.ts). */
  db?: Database;
}

/**
 * A share, with credentials optional.
 *
 * **A read-only guest share is the arrangement to prefer**, and the schema says so by making
 * a login the exception: no user means a guest mount, with no password to transmit, none to
 * write to disk even briefly, and none to leak. Credentials exist for shares that insist on
 * them.
 *
 * `user` defaults to empty rather than being absent, because the sidecar decides guest-ness
 * from an empty user and an `undefined` there would be a second way to say the same thing.
 */
const shareBody = z.object({
  label: z.string().min(1).max(120),
  host: z.string().min(1).max(255),
  share: z.string().min(1).max(255),
  user: z.string().max(255).default(""),
  password: z.string().max(512).default(""),
  domain: z.string().max(255).optional(),
  subpath: z.string().max(1024).optional(),
}).refine((v) => v.user.trim() !== "" || v.password === "", {
  message: "a password without a user is not a share anyone can mount",
  path: ["user"],
});

/**
 * Storage, as a person sees it.
 *
 * **No password is ever returned by any of these routes, and none is stored.** One is accepted
 * on the way in, handed straight to the mount sidecar, and forgotten. A share that stops
 * working is re-authenticated by typing it again, which is a small price for a database that
 * is worthless to steal.
 */
export function registerStorageRoutes(app: FastifyInstance, deps: StorageDeps): void {
  const { sources } = deps;
  const addresses = createShareAddresses({ sources, mount: deps.mount, secretBox: deps.secretBox });

  app.get("/api/storage/sources", async () => ({
    // Explicit fields rather than the row: a spread here is how a credential column added in
    // two years' time quietly starts being served to the browser.
    sources: sources.list().map((s) => ({
      id: s.id, kind: s.kind, label: s.label, path: s.path,
      host: s.smbHost, share: s.smbShare, user: s.smbUser,
      // The second address, which one Settings chose, and which one is actually in use.
      hostAlt: s.smbHostAlt, preferAlt: s.smbPreferAlt, onAlt: s.smbOnAlt,
      hostInUse: s.kind === "smb" ? hostInUse(s) : null,
      state: s.state, lastOkAt: s.lastOkAt, lastError: s.lastError, enabled: s.enabled,
    })),
    /** Without the sidecar a share cannot be mounted, so the UI should not offer to add one. */
    canAddShares: deps.mount !== undefined,
  }));

  app.post("/api/storage/test", async (req, reply) => {
    const parsed = shareBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid share" });
    if (!deps.mount) return reply.code(503).send({ error: "the mount service is not running" });

    const { label: _label, ...spec } = parsed.data;
    const result = await deps.mount.test(spec);
    // Reported, not stored: someone finds out their password is wrong while looking at the form.
    return result;
  });

  app.post("/api/storage/sources", async (req, reply) => {
    const parsed = shareBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid share" });
    if (!deps.mount) return reply.code(503).send({ error: "the mount service is not running" });

    const { label, password, ...spec } = parsed.data;
    let source;
    try {
      source = sources.addSmb({ label, ...spec });
    } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : "invalid share" });
    }
    // a new library: its summary is shown after the first sync that reads it (spec 2026-10-24)
    if (deps.db) markNewLibrary(deps.db, source.id);

    const mounted = await deps.mount.mount({ id: source.id, password, ...spec });
    if (mounted.ok && password !== "" && deps.secretBox) {
      // Stored only after a mount actually worked, so a wrong password is never persisted, and
      // only ever as ciphertext. A guest share (no password) stores nothing.
      sources.setSecret(source.id, deps.secretBox.seal(password));
    }
    if (!mounted.ok) {
      // Left in place rather than rolled back, in the state the failure actually leaves it:
      // the share is configured and not currently reachable, which is a thing a person can
      // look at and retry, unlike a share that silently failed to save.
      sources.setState(source.id, "offline", mounted.error ?? "could not mount");
      return reply.code(200).send({ id: source.id, mounted: false, error: mounted.error });
    }

    sources.setState(source.id, "connected");
    return { id: source.id, mounted: true };
  });

  app.post<{ Params: { id: string } }>("/api/storage/sources/:id/reconnect", async (req, reply) => {
    // Password now optional: a login share with a stored secret reconnects with none, which is
    // what makes the button "just work" and, below, what boot does unattended.
    const parsed = z.object({ password: z.string().max(512).optional() }).safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "invalid request" });
    if (!deps.mount) return reply.code(503).send({ error: "the mount service is not running" });

    const source = sources.get(Number(req.params.id));
    if (!source || source.kind !== "smb") return reply.code(404).send({ error: "unknown share" });

    // Fix a path left over from an earlier NAS-path config before mounting, or a share that
    // mounts fine still reads as offline against a path this process cannot see.
    sources.correctPath(source.id);

    const typed = parsed.data.password;
    let password: string;
    if (typed !== undefined && typed !== "") {
      password = typed;
    } else if ((source.smbUser ?? "").trim() !== "") {
      // A login share and nothing typed: fall back to the stored, encrypted password.
      const blob = sources.getSecret(source.id);
      if (!blob || !deps.secretBox) {
        return reply.code(400).send({ error: "a password is needed to reconnect" });
      }
      try {
        password = deps.secretBox.open(blob);
      } catch {
        return reply.code(500).send({ error: "the stored password could not be read; re-enter it" });
      }
    } else {
      password = ""; // a guest share needs none
    }

    // The address Settings chose, falling back to the share's other address if it has one.
    const result = await addresses.connect(source.id, password);

    // A freshly typed password that actually worked is (re)stored, so the next boot is automatic.
    if (result.ok && typed && typed !== "" && deps.secretBox) {
      sources.setSecret(source.id, deps.secretBox.seal(typed));
    }
    sources.setState(source.id, result.ok ? "connected" : "offline", result.error ?? null);
    return { ok: result.ok, ...(result.error ? { error: result.error } : {}) };
  });

  /** A share's second address (the NAS over Tailscale, say). Null removes it. */
  app.post<{ Params: { id: string } }>("/api/storage/sources/:id/second-address", async (req, reply) => {
    const parsed = z.object({ host: z.string().trim().max(255).nullable() }).safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "invalid address" });
    const source = sources.get(Number(req.params.id));
    if (!source || source.kind !== "smb") return reply.code(404).send({ error: "unknown share" });
    const host = parsed.data.host || null;
    if (host !== null && host === source.smbHost) return reply.code(400).send({ error: "that is already the first address" });
    const wasOnAlt = source.smbOnAlt;
    sources.setAltHost(source.id, host);
    // Taking away the address in use moves the share back to its first one.
    if (wasOnAlt && host === null && deps.mount) await addresses.connect(source.id);
    return { ok: true };
  });

  /** The Settings switch: connect by the first address or the second. */
  app.post<{ Params: { id: string } }>("/api/storage/sources/:id/use", async (req, reply) => {
    const parsed = z.object({ second: z.boolean() }).safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "invalid request" });
    if (!deps.mount) return reply.code(503).send({ error: "the mount service is not running" });
    return addresses.choose(Number(req.params.id), parsed.data.second);
  });

  app.delete<{ Params: { id: string } }>("/api/storage/sources/:id", async (req, reply) => {
    const id = Number(req.params.id);
    const source = sources.get(id);
    if (!source) return reply.code(404).send({ error: "unknown source" });

    if (deps.mount && source.kind === "smb") await deps.mount.unmount(id);
    try {
      sources.remove(id);
    } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : "could not remove" });
    }
    // The albums survive, marked offline. Removing a share is not a statement that the music
    // should be forgotten -- that is a separate confirmation on the cleanup list.
    return { ok: true };
  });
}
