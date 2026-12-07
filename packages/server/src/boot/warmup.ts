import type { LibraryProvider } from "../library/types.js";
import type { createReadiness } from "../readiness.js";
import type { createMountClient } from "../storage/client.js";
import type { createSecretBox } from "../storage/secretbox.js";
import type { createSources } from "../storage/sources.js";
import { createShareAddresses } from "../storage/addresses.js";

/**
 * Bring every stored NAS share back, unattended.
 *
 * A share added with a password kept its password (encrypted); this decrypts it and mounts,
 * so a reboot no longer needs a person to re-type it. The path each share is expected at is
 * recomputed from the current NAS-path config first, so a share added before that config
 * changed cannot stay stuck probing a path this process can no longer see. A guest share has
 * no password and no secret and just mounts; a login share with no stored secret is left
 * offline for a person to reconnect by hand -- there is nothing to try.
 */
export async function reconnectShares(deps: {
  sources: ReturnType<typeof createSources>;
  mount: ReturnType<typeof createMountClient> | undefined;
  secretBox: ReturnType<typeof createSecretBox>;
}): Promise<void> {
  const { sources, mount, secretBox } = deps;
  if (!mount) return;
  for (const s of sources.list()) {
    if (s.kind !== "smb" || !s.enabled) continue;

    sources.correctPath(s.id);

    let password = "";
    if ((s.smbUser ?? "").trim() !== "") {
      const blob = sources.getSecret(s.id);
      if (!blob) { sources.setState(s.id, "offline", "no stored password — reconnect by hand"); continue; }
      try { password = secretBox.open(blob); }
      catch { sources.setState(s.id, "offline", "stored password could not be read — reconnect by hand"); continue; }
    }

    sources.setState(s.id, "reconnecting");
    // The address Settings chose, or the share's other one if that does not answer.
    const r = await createShareAddresses({ sources, mount, secretBox }).connect(s.id, password);
    if (!r.ok) sources.setState(s.id, "offline", r.error ?? null);
    console.log(`storage: source ${s.id} ${r.ok ? "reconnected" : `offline (${r.error ?? "unknown"})`}`);
  }
}

/**
 * Hold the wall on its startup screen for a considered beat, rather than flashing a live-but-
 * not-yet-checked shelf the instant the process is up.
 *
 * The gate is readiness, not a clock: wait for the index to answer, kick the first sync, and
 * reveal once the catalogue has settled. Two bounds keep it honest -- a floor
 * (SHELF_WARMUP_MIN_MS, 0 in dev, set on the Pi) so the screen is always seen and there is
 * always a window for a slow sync, and a ceiling (SHELF_WARMUP_MAX_MS) so a Navidrome that
 * never comes up, or a sync that stalls, can never brick the wall -- it reveals the catalogue
 * it has, which is perfectly usable. Moved out of main.ts (code-health 2b).
 *
 * Every step races the ceiling, not only the reconnect and the sync: on 2026-09-27 a NAS that had
 * dropped held shelf on its startup screen for three minutes against a 45s ceiling, because
 * the scan gate lists the share (a readdir on a dead SMB mount blocks for minutes) and that step
 * was awaited bare. Speakers get a short grace of their own even past the ceiling, so a late boot
 * still finds the Sonos it was playing to.
 */
const SPEAKER_GRACE_MS = 5_000;

export async function warmup(deps: {
  minMs: number;
  maxMs: number;
  readiness: ReturnType<typeof createReadiness>;
  library: LibraryProvider;
  reconnectShares: () => Promise<void>;
  maybeScan: () => Promise<void>;
  sync: () => Promise<void>;
  firstCatalogSettled: Promise<void>;
  startSpeakers: () => Promise<void>;
}): Promise<void> {
  const { readiness } = deps;
  const started = Date.now();
  const ceiling = started + deps.maxMs;
  const until = (t: number): Promise<void> =>
    new Promise((r) => setTimeout(r, Math.max(0, t - Date.now())));

  // Before anything reads the library: mounts back first, so the sync below sees the shares.
  //
  // Bounded by the same ceiling as every other check, and it was not: a NAS that is switched
  // off, or whose address no longer resolves, held the wall on its startup screen for as long
  // as the mount took to give up -- measured at 135s on shelf against a share that was not
  // there. The reconnect is not cancelled, only stopped waiting for: a share that comes back
  // late still mounts, it just no longer decides when the shelf appears.
  readiness.set("reconnecting storage");
  const reconnecting = deps.reconnectShares()
    .catch((e) => console.error(`storage reconnect failed: ${e}`));
  await Promise.race([reconnecting, until(ceiling)]);

  readiness.set("waiting for the library index");
  while (Date.now() < ceiling) {
    const health = await Promise.race([
      deps.library.health().catch(() => ({ ok: false })),
      until(ceiling).then(() => ({ ok: false })),
    ]);
    if (health.ok) break;
    await until(Math.min(Date.now() + 1000, ceiling));
  }

  // Trigger the boot scan ourselves, now that the mounts are reconnected -- Navidrome's own
  // scan-on-startup is off precisely so it cannot fire against a mount that is not ready yet.
  // Gated: if a source is still offline, this holds off rather than scanning an empty tree.
  await Promise.race([
    deps.maybeScan().catch((e) => console.error(`scan: boot trigger failed — ${e}`)),
    until(ceiling),
  ]);

  readiness.set("syncing your collection");
  void deps.sync();
  await Promise.race([deps.firstCatalogSettled, until(ceiling)]);

  // Speakers take seconds to answer SSDP, so discovery starts early and the choice is applied
  // once it has had a chance to see them. A remembered speaker that is off falls back to the
  // wall rather than leaving the boot hanging on a device nobody switched on.
  readiness.set("finding your speakers");
  await Promise.race([
    deps.startSpeakers().catch((e) => console.error(`destinations restore failed: ${e}`)),
    until(Math.max(ceiling, Date.now() + SPEAKER_GRACE_MS)),
  ]);

  readiness.set("almost ready");
  await until(started + deps.minMs);

  readiness.markReady();
  console.log(`ready after ${Date.now() - started}ms`);
}
