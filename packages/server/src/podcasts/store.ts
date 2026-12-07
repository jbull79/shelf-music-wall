import type { Database } from "better-sqlite3";
import { readSetting as readDbSetting, writeSetting as writeDbSetting } from "../db/settings.js";
import { ON_END_VALUES, type OnEnd } from "./listening.js";

/** One episode as a feed describes it. The feed reader produces these; the store keeps them. */
export interface EpisodeInput {
  guid: string;
  title: string;
  /** ISO-8601, or null when the feed gave no readable date. */
  publishedAt: string | null;
  durationS: number | null;
  audioUrl: string;
  description: string | null;
}

export interface ShowInput {
  feedUrl: string; title: string; author: string | null;
  description: string | null; artworkUrl: string | null;
  /** The show's group from its feed, or null when the feed names none. */
  category?: string | null;
}

export interface PodcastShow extends ShowInput {
  id: number;
  category: string | null;
  /** Addresses this show was reached by or used to have; they still find it. */
  formerFeedUrls: string[];
  artHash: string | null;
  labelColours: string | null;
  subscribedAt: string;
  lastRefreshedAt: string | null;
  lastError: string | null;
  etag: string | null;
  lastModified: string | null;
  /** Unplayed episodes published after subscribing. Derived on read. */
  newCount: number;
}

export interface PodcastEpisode extends EpisodeInput {
  id: number;
  showId: number;
  positionS: number;
  playedAt: string | null;
  lastPlayedAt: string | null;
  audioFailedAt: string | null;
  isNew: boolean;
}

interface ShowRow {
  id: number; feed_url: string; title: string; author: string | null; description: string | null;
  artwork_url: string | null; art_hash: string | null; label_colours: string | null;
  subscribed_at: string; last_refreshed_at: string | null; last_error: string | null;
  etag: string | null; last_modified: string | null; new_count: number; category: string | null;
  former_feeds: string | null;
}
interface EpisodeRow {
  id: number; show_id: number; guid: string; title: string; published_at: string | null;
  duration_s: number | null; audio_url: string; description: string | null; position_s: number;
  played_at: string | null; last_played_at: string | null; audio_failed_at: string | null; is_new: number;
}

const toShow = (r: ShowRow): PodcastShow => ({
  id: r.id, feedUrl: r.feed_url, title: r.title, author: r.author, description: r.description,
  artworkUrl: r.artwork_url, artHash: r.art_hash, labelColours: r.label_colours,
  subscribedAt: r.subscribed_at, lastRefreshedAt: r.last_refreshed_at, lastError: r.last_error,
  etag: r.etag, lastModified: r.last_modified, newCount: r.new_count, category: r.category,
  formerFeedUrls: r.former_feeds === null ? [] : r.former_feeds.split("\n"),
});
const toEpisode = (r: EpisodeRow): PodcastEpisode => ({
  id: r.id, showId: r.show_id, guid: r.guid, title: r.title, publishedAt: r.published_at,
  durationS: r.duration_s, audioUrl: r.audio_url, description: r.description,
  positionS: r.position_s, playedAt: r.played_at, lastPlayedAt: r.last_played_at,
  audioFailedAt: r.audio_failed_at, isNew: r.is_new === 1,
});

// ISO-8601 strings from the same clock compare correctly as text, which is what lets "new" be a
// plain SQL comparison. published_at and subscribed_at are both written by toISOString().
const IS_NEW = "(e.played_at IS NULL AND e.published_at IS NOT NULL AND e.published_at > s.subscribed_at)";
const SHOW_SELECT = `
  SELECT s.*, (SELECT COUNT(*) FROM podcast_episodes e WHERE e.show_id = s.id AND ${IS_NEW}) AS new_count,
    (SELECT group_concat(a.url, char(10)) FROM podcast_feed_aliases a WHERE a.show_id = s.id) AS former_feeds
  FROM podcast_shows s`;
const EPISODE_SELECT = `
  SELECT e.*, ${IS_NEW} AS is_new
  FROM podcast_episodes e JOIN podcast_shows s ON s.id = e.show_id`;

export function createPodcasts(db: Database, opts: { now?: () => Date } = {}) {
  const iso = (): string => (opts.now ?? (() => new Date()))().toISOString();
  const readSetting = (key: string): string | undefined => readDbSetting(db, key);
  const writeSetting = (key: string, value: string): void => writeDbSetting(db, key, value);

  const api = {
    enabled(): boolean { return readSetting("podcasts_enabled") === "on"; },
    setEnabled(on: boolean): void { writeSetting("podcasts_enabled", on ? "on" : "off"); },
    onEnd(): OnEnd {
      const v = readSetting("podcast_on_end");
      return (ON_END_VALUES as readonly string[]).includes(v ?? "") ? v as OnEnd : "stop";
    },
    setOnEnd(v: OnEnd): void { writeSetting("podcast_on_end", v); },

    listShows(): PodcastShow[] {
      return (db.prepare(`${SHOW_SELECT} ORDER BY s.title COLLATE NOCASE, s.id`).all() as ShowRow[]).map(toShow);
    },
    show(id: number): PodcastShow | null {
      const row = db.prepare(`${SHOW_SELECT} WHERE s.id = ?`).get(id) as ShowRow | undefined;
      return row ? toShow(row) : null;
    },
    showByFeed(feedUrl: string): PodcastShow | null {
      const row = db.prepare(`${SHOW_SELECT} WHERE s.feed_url = ?
        OR s.id = (SELECT show_id FROM podcast_feed_aliases WHERE url = ?)`).get(feedUrl, feedUrl) as ShowRow | undefined;
      return row ? toShow(row) : null;
    },
    /** Remember an address a show used to have (or was reached by), so it still finds the show. */
    addFormerFeed(showId: number, url: string): void {
      db.prepare(`INSERT INTO podcast_feed_aliases (url, show_id) SELECT ?, ?
                  WHERE NOT EXISTS (SELECT 1 FROM podcast_shows WHERE feed_url = ?)
                  ON CONFLICT (url) DO UPDATE SET show_id = excluded.show_id`).run(url, showId, url);
    },

    /** Idempotent on the feed URL: subscribing twice is one show. */
    subscribe(input: ShowInput): PodcastShow {
      const existing = api.showByFeed(input.feedUrl);
      if (existing) return existing;
      const info = db.prepare(`
        INSERT INTO podcast_shows (feed_url, title, author, description, artwork_url, category, subscribed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(input.feedUrl, input.title, input.author, input.description, input.artworkUrl,
        input.category ?? null, iso());
      return api.show(Number(info.lastInsertRowid))!;
    },

    /** Deletes the show; its episodes and positions go with it (ON DELETE CASCADE). */
    unsubscribe(id: number): boolean {
      return db.prepare("DELETE FROM podcast_shows WHERE id = ?").run(id).changes > 0;
    },

    /**
     * Writes what the feed says now. Listening state is never touched, and an episode the feed has
     * dropped is kept (it may still be playable, and its position matters). Returns how many rows
     * were new.
     */
    upsertEpisodes(showId: number, episodes: readonly EpisodeInput[]): number {
      const before = (db.prepare("SELECT COUNT(*) AS n FROM podcast_episodes WHERE show_id = ?").get(showId) as { n: number }).n;
      const up = db.prepare(`
        INSERT INTO podcast_episodes (show_id, guid, title, published_at, duration_s, audio_url, description)
        VALUES (@showId, @guid, @title, @publishedAt, @durationS, @audioUrl, @description)
        ON CONFLICT (show_id, guid) DO UPDATE SET
          title = excluded.title, published_at = excluded.published_at, duration_s = excluded.duration_s,
          description = excluded.description,
          audio_failed_at = CASE WHEN audio_url = excluded.audio_url THEN audio_failed_at ELSE NULL END,
          audio_url = excluded.audio_url`);
      db.transaction(() => { for (const e of episodes) up.run({ showId, ...e }); })();
      const after = (db.prepare("SELECT COUNT(*) AS n FROM podcast_episodes WHERE show_id = ?").get(showId) as { n: number }).n;
      return after - before;
    },

    /**
     * The outcome of reading the feed. Always stamps last_refreshed_at. A permanent move updates the
     * stored feed URL, unless another subscription already has that URL.
     */
    recordRefresh(showId: number, r: {
      error: string | null; etag?: string | null; lastModified?: string | null; feedUrl?: string;
      meta?: { title: string; author: string | null; description: string | null; artworkUrl: string | null; category?: string | null };
    }): void {
      db.transaction(() => {
        db.prepare("UPDATE podcast_shows SET last_refreshed_at = ?, last_error = ? WHERE id = ?").run(iso(), r.error, showId);
        if (r.etag !== undefined || r.lastModified !== undefined) {
          db.prepare("UPDATE podcast_shows SET etag = ?, last_modified = ? WHERE id = ?")
            .run(r.etag ?? null, r.lastModified ?? null, showId);
        }
        if (r.feedUrl !== undefined) {
          const was = (db.prepare("SELECT feed_url FROM podcast_shows WHERE id = ?").get(showId) as { feed_url: string } | undefined)?.feed_url;
          const moved = db.prepare(`UPDATE podcast_shows SET feed_url = ?
                      WHERE id = ? AND NOT EXISTS (SELECT 1 FROM podcast_shows WHERE feed_url = ?)`)
            .run(r.feedUrl, showId, r.feedUrl).changes > 0;
          if (moved && was !== undefined && was !== r.feedUrl) {
            db.prepare("DELETE FROM podcast_feed_aliases WHERE url = ?").run(r.feedUrl);
            api.addFormerFeed(showId, was);
          }
        }
        if (r.meta) {
          db.prepare("UPDATE podcast_shows SET title = ?, author = ?, description = ?, artwork_url = ?, category = ? WHERE id = ?")
            .run(r.meta.title, r.meta.author, r.meta.description, r.meta.artworkUrl, r.meta.category ?? null, showId);
        }
      })();
    },

    setArt(showId: number, art: { artHash: string | null; labelColours: string | null }): void {
      db.prepare("UPDATE podcast_shows SET art_hash = ?, label_colours = ? WHERE id = ?")
        .run(art.artHash, art.labelColours, showId);
    },

    /** Newest first; an episode with no date sorts after every dated one. */
    episodes(showId: number): PodcastEpisode[] {
      return (db.prepare(`${EPISODE_SELECT} WHERE e.show_id = ?
        ORDER BY e.published_at IS NULL, e.published_at DESC, e.id DESC`).all(showId) as EpisodeRow[]).map(toEpisode);
    },
    episode(id: number): PodcastEpisode | null {
      const row = db.prepare(`${EPISODE_SELECT} WHERE e.id = ?`).get(id) as EpisodeRow | undefined;
      return row ? toEpisode(row) : null;
    },

    savePosition(id: number, positionS: number): void {
      db.prepare("UPDATE podcast_episodes SET position_s = ? WHERE id = ?").run(Math.max(0, positionS), id);
    },
    /** Played or not, from the threshold or by hand. Either way the saved position is cleared. */
    setPlayed(id: number, played: boolean): void {
      db.prepare("UPDATE podcast_episodes SET played_at = ?, position_s = 0 WHERE id = ?").run(played ? iso() : null, id);
    },
    markListened(id: number): void {
      db.prepare("UPDATE podcast_episodes SET last_played_at = ? WHERE id = ?").run(iso(), id);
    },
    setAudioFailed(id: number, failed: boolean): void {
      db.prepare("UPDATE podcast_episodes SET audio_failed_at = ? WHERE id = ?").run(failed ? iso() : null, id);
    },

    /** "Play the show's next episode": oldest unplayed episode published after this one. */
    nextEpisodeAfter(id: number): PodcastEpisode | null {
      const cur = api.episode(id);
      if (!cur || cur.publishedAt === null) return null;
      const row = db.prepare(`${EPISODE_SELECT}
        WHERE e.show_id = ? AND e.played_at IS NULL AND e.published_at > ?
        ORDER BY e.published_at ASC, e.id ASC LIMIT 1`).get(cur.showId, cur.publishedAt) as EpisodeRow | undefined;
      return row ? toEpisode(row) : null;
    },
  };
  return api;
}

export type Podcasts = ReturnType<typeof createPodcasts>;
