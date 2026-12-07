import type { Database } from "../db/index.js";

/** The songs confirmed to be on the album they are tagged as on, though another act is credited. */
export function memberSet(db: Database): Set<string> {
  return new Set((db.prepare("SELECT upstream_id u FROM album_members WHERE verdict = 'member'").all() as { u: string }[]).map((r) => r.u));
}

/** What the release lookup said of one song. */
export function setVerdict(db: Database, upstreamId: string, verdict: "member" | "not"): void {
  db.prepare(`INSERT INTO album_members (upstream_id, verdict, checked_at) VALUES (?, ?, ?)
    ON CONFLICT (upstream_id) DO UPDATE SET verdict = excluded.verdict, checked_at = excluded.checked_at`)
    .run(upstreamId, verdict, new Date().toISOString());
}

export function verdictOf(db: Database, upstreamId: string): "member" | "not" | null {
  return (db.prepare("SELECT verdict v FROM album_members WHERE upstream_id = ?").get(upstreamId) as { v: "member" | "not" } | undefined)?.v ?? null;
}
