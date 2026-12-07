import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import type { Lyrics } from "./lrc.js";
import { ASK_AGAIN_AFTER_MS, createLyrics } from "./service.js";

let dir: string; let db: Database;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-lyrics-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

const timed: Lyrics = { synced: true, lines: [{ t: 1, text: "timed" }] };
const text = (w: string): Lyrics => ({ synced: false, lines: [{ t: null, text: w }] });
const track = { workId: "h1:t", albumWorkId: "h1:a", title: "Song", artist: "Band", disc: 1, track: 1, durationS: 200, upstreamId: "up1", missingSince: null, hiddenAt: null };

function build(o: { own?: Lyrics | null; online?: Lyrics | null | Error; at?: () => Date } = {}) {
  const find = vi.fn(async () => { if (o.online instanceof Error) throw o.online; return o.online ?? null; });
  const lyrics = createLyrics({
    db,
    store: { getTrack: (id: string) => (id === track.workId ? track : undefined), getAlbum: () => ({ title: "Album" }) } as never,
    library: { lyrics: async () => o.own ?? null },
    lrclib: { find },
    log: () => {},
    ...(o.at ? { now: o.at } : {}),
  });
  return { lyrics, find };
}

describe("choosing lyrics: timed only (The owner's rule)", () => {
  const online = { synced: true, lines: [{ t: 2, text: "online" }] };

  it("the song's own file, when its lyrics are timed -- without asking LRCLIB", async () => {
    const { lyrics, find } = build({ own: timed, online });
    expect(await lyrics.forTrack("h1:t")).toEqual(timed);
    expect(find).not.toHaveBeenCalled();
  });

  it("otherwise LRCLIB's timed lyrics, even when the file has plain text", async () => {
    const { lyrics } = build({ own: text("file words"), online });
    expect(await lyrics.forTrack("h1:t")).toEqual(online);
  });

  it("never plain text: no timed lyrics anywhere means none", async () => {
    const { lyrics } = build({ own: text("file words"), online: null });
    expect(await lyrics.forTrack("h1:t")).toBeNull();
  });
});

describe("remembering", () => {
  it("asks once: a found song is served from the database next time", async () => {
    const { lyrics, find } = build({ online: timed });
    await lyrics.forTrack("h1:t"); await lyrics.forTrack("h1:t");
    expect(find).toHaveBeenCalledTimes(1);
  });

  it("remembers 'none' for a month, then asks again", async () => {
    let t = new Date("2026-09-28T12:00:00Z");
    const { lyrics, find } = build({ online: null, at: () => t });
    expect(await lyrics.forTrack("h1:t")).toBeNull();
    t = new Date(t.getTime() + ASK_AGAIN_AFTER_MS - 1000);
    await lyrics.forTrack("h1:t");
    expect(find).toHaveBeenCalledTimes(1);
    t = new Date(t.getTime() + 2000);
    await lyrics.forTrack("h1:t");
    expect(find).toHaveBeenCalledTimes(2);
  });

  it("does not remember a failed lookup as 'none' (offline): asks again next time", async () => {
    const { lyrics, find } = build({ own: text("file words"), online: new Error("offline") });
    expect(await lyrics.forTrack("h1:t")).toBeNull();
    await lyrics.forTrack("h1:t");
    expect(find).toHaveBeenCalledTimes(2);
  });

  it("has nothing for something that is not a library track (a station, an episode)", async () => {
    const { lyrics, find } = build({ online: timed });
    expect(await lyrics.forTrack("station:3")).toBeNull();
    expect(find).not.toHaveBeenCalled();
  });
});
