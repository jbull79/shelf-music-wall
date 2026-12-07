import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { createPodcasts, type EpisodeInput } from "./store.js";

let dir: string; let db: Database;
let clock = new Date("2026-09-20T12:00:00.000Z");
const now = (): Date => clock;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-podcasts-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  clock = new Date("2026-09-20T12:00:00.000Z");
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

const ep = (guid: string, publishedAt: string | null, over: Partial<EpisodeInput> = {}): EpisodeInput => ({
  guid, title: `Episode ${guid}`, publishedAt, durationS: 1800,
  audioUrl: `https://cdn.example/${guid}.mp3`, description: null, ...over,
});
const show = { feedUrl: "https://feeds.example/show.xml", title: "The Show", author: "Someone", description: null, artworkUrl: null };

describe("podcasts store", () => {
  it("is off, and stops at the end of an episode, until told otherwise", () => {
    const p = createPodcasts(db, { now });
    expect(p.enabled()).toBe(false);
    expect(p.onEnd()).toBe("stop");
    p.setEnabled(true); p.setOnEnd("next");
    expect(p.enabled()).toBe(true);
    expect(p.onEnd()).toBe("next");
  });

  it("subscribes once per feed URL", () => {
    const p = createPodcasts(db, { now });
    const a = p.subscribe(show);
    const b = p.subscribe(show);
    expect(b.id).toBe(a.id);
    expect(p.listShows()).toHaveLength(1);
    expect(a.subscribedAt).toBe("2026-09-20T12:00:00.000Z");
  });

  it("lists shows alphabetically, ignoring case", () => {
    const p = createPodcasts(db, { now });
    p.subscribe({ ...show, feedUrl: "https://a/1", title: "zebra talk" });
    p.subscribe({ ...show, feedUrl: "https://a/2", title: "Apple Hour" });
    p.subscribe({ ...show, feedUrl: "https://a/3", title: "middle" });
    expect(p.listShows().map((s) => s.title)).toEqual(["Apple Hour", "middle", "zebra talk"]);
  });

  it("counts as new only unplayed episodes published after subscribing", () => {
    const p = createPodcasts(db, { now });
    const s = p.subscribe(show);
    p.upsertEpisodes(s.id, [
      ep("old", "2026-09-01T00:00:00.000Z"),
      ep("new1", "2026-09-21T00:00:00.000Z"),
      ep("new2", "2026-09-22T00:00:00.000Z"),
      ep("undated", null),
    ]);
    expect(p.show(s.id)!.newCount).toBe(2);
    const new1 = p.episodes(s.id).find((e) => e.guid === "new1")!;
    p.setPlayed(new1.id, true);
    expect(p.show(s.id)!.newCount).toBe(1);
    expect(p.episodes(s.id).filter((e) => e.isNew).map((e) => e.guid)).toEqual(["new2"]);
  });

  it("lists episodes newest first, undated last", () => {
    const p = createPodcasts(db, { now });
    const s = p.subscribe(show);
    p.upsertEpisodes(s.id, [ep("a", "2026-09-01T00:00:00.000Z"), ep("u", null), ep("b", "2026-09-10T00:00:00.000Z")]);
    expect(p.episodes(s.id).map((e) => e.guid)).toEqual(["b", "a", "u"]);
  });

  it("re-reading a feed updates episodes without touching listening state or duplicating", () => {
    const p = createPodcasts(db, { now });
    const s = p.subscribe(show);
    p.upsertEpisodes(s.id, [ep("a", "2026-09-21T00:00:00.000Z")]);
    const a = p.episodes(s.id)[0]!;
    p.savePosition(a.id, 300);
    const inserted = p.upsertEpisodes(s.id, [ep("a", "2026-09-21T00:00:00.000Z", { title: "Renamed" }), ep("b", null)]);
    expect(inserted).toBe(1);
    const again = p.episode(a.id)!;
    expect(again.title).toBe("Renamed");
    expect(again.positionS).toBe(300);
    expect(p.episodes(s.id)).toHaveLength(2);
  });

  it("a new audio URL clears an earlier audio failure", () => {
    const p = createPodcasts(db, { now });
    const s = p.subscribe(show);
    p.upsertEpisodes(s.id, [ep("a", null)]);
    const a = p.episodes(s.id)[0]!;
    p.setAudioFailed(a.id, true);
    p.upsertEpisodes(s.id, [ep("a", null)]);
    expect(p.episode(a.id)!.audioFailedAt).not.toBeNull();
    p.upsertEpisodes(s.id, [ep("a", null, { audioUrl: "https://cdn.example/moved.mp3" })]);
    expect(p.episode(a.id)!.audioFailedAt).toBeNull();
  });

  it("marking played clears the position; unplayed keeps it cleared", () => {
    const p = createPodcasts(db, { now });
    const s = p.subscribe(show);
    p.upsertEpisodes(s.id, [ep("a", null)]);
    const a = p.episodes(s.id)[0]!;
    p.savePosition(a.id, 600);
    p.setPlayed(a.id, true);
    expect(p.episode(a.id)).toMatchObject({ positionS: 0, playedAt: "2026-09-20T12:00:00.000Z" });
    p.setPlayed(a.id, false);
    expect(p.episode(a.id)).toMatchObject({ positionS: 0, playedAt: null });
  });

  it("finds the same show's next unplayed episode, oldest first after this one", () => {
    const p = createPodcasts(db, { now });
    const s = p.subscribe(show);
    p.upsertEpisodes(s.id, [
      ep("1", "2026-09-01T00:00:00.000Z"), ep("2", "2026-09-02T00:00:00.000Z"),
      ep("3", "2026-09-03T00:00:00.000Z"), ep("4", "2026-09-04T00:00:00.000Z"),
    ]);
    const byGuid = (g: string) => p.episodes(s.id).find((e) => e.guid === g)!;
    p.setPlayed(byGuid("2").id, true);
    expect(p.nextEpisodeAfter(byGuid("1").id)?.guid).toBe("3");
    expect(p.nextEpisodeAfter(byGuid("4").id)).toBeNull();
  });

  it("records a refresh, and a permanent move only when the new URL is free", () => {
    const p = createPodcasts(db, { now });
    const s = p.subscribe(show);
    const other = p.subscribe({ ...show, feedUrl: "https://taken/feed" });
    p.recordRefresh(s.id, { error: "HTTP 500" });
    expect(p.show(s.id)).toMatchObject({ lastError: "HTTP 500", lastRefreshedAt: "2026-09-20T12:00:00.000Z" });
    p.recordRefresh(s.id, { error: null, etag: "\"v2\"", feedUrl: "https://taken/feed" });
    expect(p.show(s.id)).toMatchObject({ lastError: null, etag: "\"v2\"", feedUrl: show.feedUrl });
    p.recordRefresh(s.id, { error: null, feedUrl: "https://moved/feed" });
    expect(p.show(s.id)!.feedUrl).toBe("https://moved/feed");
    expect(p.show(other.id)!.feedUrl).toBe("https://taken/feed");
  });

  it("unsubscribing deletes the show and its episodes, and ids are never reused", () => {
    const p = createPodcasts(db, { now });
    const s = p.subscribe(show);
    p.upsertEpisodes(s.id, [ep("a", null)]);
    const a = p.episodes(s.id)[0]!;
    expect(p.unsubscribe(s.id)).toBe(true);
    expect(p.show(s.id)).toBeNull();
    expect(p.episode(a.id)).toBeNull();
    const s2 = p.subscribe(show);
    p.upsertEpisodes(s2.id, [ep("a", null)]);
    expect(s2.id).toBeGreaterThan(s.id);
    expect(p.episodes(s2.id)[0]!.id).toBeGreaterThan(a.id);
  });
});
