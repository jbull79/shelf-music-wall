import { connect } from "node:net";
import type { MountClient } from "./client.js";
import type { SecretBox } from "./secretbox.js";
import type { createSources, Source } from "./sources.js";

/**
 * One share, two ways to reach it: the NAS on the home network, and the same NAS over Tailscale
 * (the owner, 2026-09-28). Settings picks one; if it stops answering, Shelf moves to the other on its
 * own, and moves back once the chosen one answers again and nothing is playing.
 *
 * Either way it is the same share mounted at the same point, so the library, stars and play
 * counts never notice which road the files came by.
 */

/** How many checks in a row the address in use must fail before Shelf moves off it. */
export const FAILS_BEFORE_MOVING = 2;

export type MountResult = { ok: boolean; error?: string };

/** Whether the NAS answers on its file-sharing port at this address. Quick, and needs no password. */
export function smbAnswers(host: string, timeoutMs = 3000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port: 445 });
    const done = (ok: boolean): void => { socket.destroy(); resolve(ok); };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

export function createShareAddresses(deps: {
  sources: ReturnType<typeof createSources>;
  mount: MountClient | undefined;
  secretBox: SecretBox | undefined;
  /** Defaults to a TCP check of port 445. */
  answers?: (host: string) => Promise<boolean>;
  /** False while music is playing: moving back to the chosen address remounts, which would cut it. */
  canMoveBack?: () => boolean;
  log?: (message: string) => void;
}) {
  const { sources } = deps;
  const answers = deps.answers ?? ((h: string) => smbAnswers(h));
  const log = deps.log ?? ((m: string) => console.log(m));
  const failing = new Map<number, number>();

  const hostFor = (s: Source, alt: boolean): string => (alt ? s.smbHostAlt : s.smbHost) ?? "";

  /** The stored password, decrypted; "" for a guest share. */
  function passwordFor(s: Source): { ok: true; password: string } | { ok: false; error: string } {
    if ((s.smbUser ?? "").trim() === "") return { ok: true, password: "" };
    const blob = sources.getSecret(s.id);
    if (!blob || !deps.secretBox) return { ok: false, error: "no stored password — reconnect by hand" };
    try { return { ok: true, password: deps.secretBox.open(blob) }; }
    catch { return { ok: false, error: "stored password could not be read — reconnect by hand" }; }
  }

  /** Mount the share by one of its addresses; on success, record that it is the one in use. */
  async function mountBy(s: Source, alt: boolean, password?: string): Promise<MountResult> {
    if (!deps.mount) return { ok: false, error: "the mount service is not running" };
    if (alt && !s.smbHostAlt) return { ok: false, error: "this share has no second address" };
    let pw = password;
    if (pw === undefined) {
      const p = passwordFor(s);
      if (!p.ok) return { ok: false, error: p.error };
      pw = p.password;
    }
    const r = await deps.mount.mount({
      id: s.id, host: hostFor(s, alt), share: s.smbShare ?? "", user: s.smbUser ?? "",
      password: pw, domain: s.smbDomain ?? undefined, subpath: s.smbSubpath ?? undefined,
    });
    if (r.ok) {
      sources.setOnAlt(s.id, alt);
      sources.setState(s.id, "connected");
      failing.delete(s.id);
    }
    return { ok: r.ok, ...(r.error ? { error: r.error } : {}) };
  }

  return {
    passwordFor,
    mountBy,

    /**
     * Mount a share the way Settings has it: the chosen address first, the other if that fails.
     * Used at boot and by Reconnect, so a share whose chosen road is down still comes up.
     */
    async connect(id: number, password?: string): Promise<MountResult> {
      const s = sources.get(id);
      if (!s || s.kind !== "smb") return { ok: false, error: "unknown share" };
      const first = await mountBy(s, s.smbPreferAlt, password);
      if (first.ok || !s.smbHostAlt) return first;
      const other = await mountBy(s, !s.smbPreferAlt, password);
      if (other.ok) {
        log(`storage: ${s.label} is on ${hostFor(s, !s.smbPreferAlt)} — ${hostFor(s, s.smbPreferAlt)} did not answer (${first.error ?? "unknown"})`);
        return other;
      }
      return first;
    },

    /**
     * The Settings switch. Moves the share to the chosen address; if that does not work, puts it
     * back where it was, keeps the old choice, and says why -- the music never goes offline
     * because of a switch.
     */
    async choose(id: number, alt: boolean): Promise<MountResult & { onAlt: boolean }> {
      const s = sources.get(id);
      if (!s || s.kind !== "smb") return { ok: false, error: "unknown share", onAlt: false };
      if (alt && !s.smbHostAlt) return { ok: false, error: "this share has no second address", onAlt: s.smbOnAlt };
      if (s.smbOnAlt === alt && s.state === "connected") {
        sources.setPreferAlt(id, alt);
        return { ok: true, onAlt: alt };
      }
      const r = await mountBy(s, alt);
      if (r.ok) {
        sources.setPreferAlt(id, alt);
        return { ok: true, onAlt: alt };
      }
      // Back to the road it was on, so the switch costs nothing.
      await mountBy(s, s.smbOnAlt);
      return { ok: false, error: r.error ?? "could not connect", onAlt: s.smbOnAlt };
    },

    /**
     * Run on a timer. For each share with two addresses: if the one in use has stopped answering
     * (twice in a row) and the other answers, move to the other; if Shelf is on the fallback and
     * the chosen one answers again, move back -- but only while nothing is playing.
     */
    async watch(): Promise<void> {
      for (const s of sources.list()) {
        if (s.kind !== "smb" || !s.enabled || !s.smbHostAlt) continue;
        const inUse = hostFor(s, s.smbOnAlt);
        const other = hostFor(s, !s.smbOnAlt);

        if (!(await answers(inUse))) {
          const fails = (failing.get(s.id) ?? 0) + 1;
          failing.set(s.id, fails);
          if (fails < FAILS_BEFORE_MOVING || !(await answers(other))) continue;
          const r = await mountBy(s, !s.smbOnAlt);
          log(r.ok
            ? `storage: ${s.label} moved to ${other} — ${inUse} stopped answering`
            : `storage: ${s.label} could not move to ${other} (${r.error ?? "unknown"})`);
          continue;
        }
        failing.delete(s.id);

        if (s.smbOnAlt !== s.smbPreferAlt && (deps.canMoveBack?.() ?? true)
            && (await answers(hostFor(s, s.smbPreferAlt)))) {
          const r = await mountBy(s, s.smbPreferAlt);
          if (r.ok) log(`storage: ${s.label} back on ${hostFor(s, s.smbPreferAlt)}`);
        }
      }
    },
  };
}
export type ShareAddresses = ReturnType<typeof createShareAddresses>;
