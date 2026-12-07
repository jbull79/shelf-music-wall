import type { Database } from "better-sqlite3";

export type SourceState = "connected" | "degraded" | "reconnecting" | "offline";

export interface Source {
  id: number;
  kind: "local" | "smb";
  label: string;
  path: string;
  smbHost: string | null;
  smbShare: string | null;
  smbUser: string | null;
  smbDomain: string | null;
  smbSubpath: string | null;
  /** A second address for the same share (the NAS over Tailscale, say), or null. */
  smbHostAlt: string | null;
  /** Settings' choice: connect by the second address. */
  smbPreferAlt: boolean;
  /** Which address is mounted now -- differs from the choice while Shelf has fallen back. */
  smbOnAlt: boolean;
  state: SourceState;
  lastOkAt: string | null;
  lastError: string | null;
  enabled: boolean;
}

interface SourceRow {
  id: number; kind: "local" | "smb"; label: string; path: string;
  smb_host: string | null; smb_share: string | null; smb_user: string | null;
  smb_domain: string | null; smb_subpath: string | null;
  smb_host_alt: string | null; smb_prefer_alt: number; smb_on_alt: number;
  state: SourceState; last_ok_at: string | null; last_error: string | null; enabled: number;
}

const toSource = (r: SourceRow): Source => ({
  id: r.id, kind: r.kind, label: r.label, path: r.path,
  smbHost: r.smb_host, smbShare: r.smb_share, smbUser: r.smb_user,
  smbDomain: r.smb_domain, smbSubpath: r.smb_subpath,
  smbHostAlt: r.smb_host_alt, smbPreferAlt: r.smb_prefer_alt === 1, smbOnAlt: r.smb_on_alt === 1,
  state: r.state, lastOkAt: r.last_ok_at, lastError: r.last_error, enabled: r.enabled === 1,
});

/** The address a share is mounted by right now. */
export function hostInUse(s: Pick<Source, "smbHost" | "smbHostAlt" | "smbOnAlt">): string {
  return (s.smbOnAlt && s.smbHostAlt ? s.smbHostAlt : s.smbHost) ?? "";
}

/**
 * Where the music lives, and whether we currently believe we can see it.
 *
 * **No password is stored here, and the table has no column for one.** A share's credentials
 * are handed to the mount sidecar when a mount is made and are never written to our database;
 * `cred_ref` names them somewhere else if a future implementation needs to. A stolen SQLite
 * file should not be a stolen NAS.
 *
 * The distinction this module exists to make is the one that has already cost real time: a
 * source we cannot currently see is *not* a source whose music has been deleted. `state` is
 * what lets the sync tell those apart, and `connectedIds()` is what it acts on.
 */
/**
 * Where NAS mounts appear **to this process**.
 *
 * The sidecar mounts at its own root; the server sees the same mount somewhere else entirely,
 * because the two containers arrange their volumes differently. Recording the sidecar's path
 * and then probing it left a perfectly good share reported as degraded with an ENOENT.
 */
const DEFAULT_NAS_PATH = "/mnt/shelf";

export function createSources(db: Database, opts: { nasPath?: string } = {}) {
  const nasPath = opts.nasPath ?? DEFAULT_NAS_PATH;
  const all = db.prepare("SELECT * FROM sources ORDER BY id");

  return {
    list(): Source[] {
      return (all.all() as SourceRow[]).map(toSource);
    },

    get(id: number): Source | undefined {
      const row = db.prepare("SELECT * FROM sources WHERE id = ?").get(id) as SourceRow | undefined;
      return row ? toSource(row) : undefined;
    },

    /**
     * Added in `reconnecting`, never `connected`: nothing has proved the share is reachable
     * yet, and a source that claims to be connected before it has been probed would let the
     * very first sync mark a whole library missing.
     */
    /** `user` empty means a guest share, which is the shape to prefer. See mount/src/cifs.ts. */
    addSmb(input: {
      label: string; host: string; share: string; user: string;
      domain?: string | undefined; subpath?: string | undefined;
    }): Source {
      const label = input.label.trim();
      if (label === "") throw new Error("a source needs a label");
      if (input.host.trim() === "" || input.share.trim() === "") {
        throw new Error("a share needs a host and a share name");
      }

      // The mount point is ours to choose, not the user's to supply: a path from outside would
      // be a way to point the mounter anywhere on the filesystem.
      const info = db.prepare(
        `INSERT INTO sources (kind, label, path, smb_host, smb_share, smb_user, smb_domain,
                              smb_subpath, state, enabled)
         VALUES ('smb', ?, '', ?, ?, ?, ?, ?, 'reconnecting', 1)`,
      ).run(label, input.host.trim(), input.share.trim(), input.user.trim(),
            input.domain?.trim() ?? null, input.subpath?.trim() ?? null);

      const id = Number(info.lastInsertRowid);
      db.prepare("UPDATE sources SET path = ? WHERE id = ?").run(`${nasPath}/${id}`, id);
      return this.get(id)!;
    },

    /**
     * Forgets a share. **Its albums survive.**
     *
     * They are stamped missing and detached, not deleted: a person removing a source is
     * saying "this music is not available here any more", which is exactly what
     * `missing_since` means, and the never-hard-delete rule holds. They render as offline and
     * can be cleared from the existing cleanup list if the person wants them gone -- one
     * confirmation for the source and another for the music, which are different decisions.
     */
    remove(id: number): void {
      const source = this.get(id);
      if (source?.kind === "local") throw new Error("the local source cannot be removed");

      const now = new Date().toISOString();
      const tx = db.transaction(() => {
        db.prepare(
          "UPDATE tracks SET missing_since = COALESCE(missing_since, ?) WHERE album_work_id IN "
          + "(SELECT work_id FROM albums WHERE source_id = ?)",
        ).run(now, id);
        // a song is filed under the share that holds its file, whatever its album is filed under
        db.prepare(
          "UPDATE tracks SET missing_since = COALESCE(missing_since, ?), source_id = NULL "
          + "WHERE source_id = ?",
        ).run(now, id);
        db.prepare(
          "UPDATE albums SET missing_since = COALESCE(missing_since, ?), source_id = NULL "
          + "WHERE source_id = ?",
        ).run(now, id);
        db.prepare("DELETE FROM sources WHERE id = ?").run(id);
      });
      tx();
    },

    setState(id: number, state: SourceState, error: string | null = null): void {
      const okAt = state === "connected" ? new Date().toISOString() : null;
      db.prepare(
        "UPDATE sources SET state = ?, last_error = ?, last_ok_at = COALESCE(?, last_ok_at) "
        + "WHERE id = ?",
      ).run(state, error, okAt, id);
    },

    /**
     * The encrypted password blob for a share, or null. Read by name, never as part of a
     * `Source`: a secret must not ride along wherever a source is listed, returned or logged,
     * so it is kept off that object entirely and fetched only by the code that mounts.
     */
    getSecret(id: number): string | null {
      const r = db.prepare("SELECT smb_secret FROM sources WHERE id = ?")
        .get(id) as { smb_secret: string | null } | undefined;
      return r?.smb_secret ?? null;
    },

    /** Stores (or with null clears) the encrypted password blob for a share. */
    setSecret(id: number, blob: string | null): void {
      db.prepare("UPDATE sources SET smb_secret = ? WHERE id = ?").run(blob, id);
    },

    /**
     * Corrects the mount point the server expects to see the share at. The path is chosen from
     * the NAS-path config at add time, so a share added before that config changed can hold a
     * stale one; boot recomputes it. Never the user's to supply -- an arbitrary path here would
     * point the prober, and worse the mounter, anywhere on the filesystem.
     */
    setPath(id: number, path: string): void {
      db.prepare("UPDATE sources SET path = ? WHERE id = ?").run(path, id);
    },

    /**
     * Resets a share's path to where this build expects to see it -- `nasPath/<id>`. A share
     * added under a different NAS-path config keeps the old path until this runs, which is the
     * stale-path bug that made a perfectly mounted share look offline. Boot and reconnect both
     * call it; the value comes from config, never from the request.
     */
    correctPath(id: number): void {
      db.prepare("UPDATE sources SET path = ? WHERE id = ?").run(`${nasPath}/${id}`, id);
    },

    /**
     * Sets (or with null removes) a share's second address. Removing it puts the share back on
     * its first address, as far as the record goes; the caller remounts.
     */
    setAltHost(id: number, host: string | null): void {
      const h = host?.trim() || null;
      db.prepare(
        "UPDATE sources SET smb_host_alt = ?, smb_prefer_alt = CASE WHEN ? IS NULL THEN 0 ELSE smb_prefer_alt END, "
        + "smb_on_alt = CASE WHEN ? IS NULL THEN 0 ELSE smb_on_alt END WHERE id = ? AND kind = 'smb'",
      ).run(h, h, h, id);
    },

    setPreferAlt(id: number, alt: boolean): void {
      db.prepare("UPDATE sources SET smb_prefer_alt = ? WHERE id = ?").run(alt ? 1 : 0, id);
    },

    setOnAlt(id: number, alt: boolean): void {
      db.prepare("UPDATE sources SET smb_on_alt = ? WHERE id = ?").run(alt ? 1 : 0, id);
    },

    setEnabled(id: number, enabled: boolean): void {
      db.prepare("UPDATE sources SET enabled = ? WHERE id = ?").run(enabled ? 1 : 0, id);
    },

    /**
     * The sources the sync is allowed to treat as evidence.
     *
     * Only a source we can see right now can testify that its music is gone. Everything else
     * -- degraded, reconnecting, offline, disabled -- says nothing either way, and the sync
     * must leave those albums exactly as they are.
     */
    connectedIds(): number[] {
      return (db.prepare(
        "SELECT id FROM sources WHERE enabled = 1 AND state = 'connected'",
      ).all() as { id: number }[]).map((r) => r.id);
    },
  };
}
