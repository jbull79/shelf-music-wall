import type { Database } from "better-sqlite3";
import type { createCatalogStore } from "../catalog/store.js";
import type { createPlaylists } from "../collection/playlists.js";
import type { Stars } from "../collection/stars.js";
import { autoLookup } from "../artprovider/naming.js";
import { episodeIdOf, episodeWorkId } from "../podcasts/ids.js";
import { clearEndedEarly, noteEndedEarly } from "../library/cutShort.js";
import { reachedPlayed, resumeFrom, SAVE_EVERY_S, shouldSave } from "../podcasts/listening.js";
import { episodeToPlay } from "../podcasts/next.js";
import type { Podcasts } from "../podcasts/store.js";
import { STATION_PREFIX, stationIdOf } from "../radio/ids.js";
import { isManifest, type createStations } from "../radio/stations.js";
import { displaySetting, type DisplaySettingKey } from "../settings/display.js";
import type { Levelling, Sink, SinkTrack } from "../sinks/types.js";
import type { MusicConnection, NotAnswering } from "./musicConnection.js";
import {
  EMPTY_STATE, current, isLive, next as nextTrack, pause as pauseState, previous as prevState,
  queueLast, queueNext, removeAt, clearQueue as clearQueueState, replaceQueue, reportPosition as reportPositionState,
  resume as resumeState, seek as seekState, stop as stopState,
  trackEnded as endedState, moveAt, type PlayerState, type QueueEntry,
  afterThis, shuffled, shuffleUpcoming, unshuffle, type Repeat,
} from "./state.js";

export interface PublicPlayerState {
  status: PlayerState["status"];
  positionS: number;
  index: number;
  current: (QueueEntry & { streamPath: string }) | null;
  queue: QueueEntry[];
  sink: string;
  /**
   * What a station says it is playing, from the stream's own ICY metadata. Null for anything
   * in the library, which has real tags, and null for a station that has not said yet.
   */
  liveTitle: string | null;
  /**
   * A proxy path to the current track's artwork, when a metadata source gives one per song
   * (BBC RMS does). A Shelf route, never the origin URL -- the wall must not fetch a BBC image
   * itself. Null for the library (real sleeves) and for a station that has not said yet.
   */
  liveArt: string | null;
  /**
   * Output level, 0..1. Server-authoritative like everything else here: any client -- the
   * wall, or a phone controlling it -- sets it, the server persists it, and the sink applies it
   * to its output. Survives a restart; a wall that comes
   * back at full blast because the power blinked is exactly what nobody wants.
   */
  volume: number;
  /**
   * Whether anything is turning this state into sound. "none" while "This screen" has no output
   * behind it (a machine with no sound card). A phone then says so rather than showing "playing"
   * to a silent room.
   */
  audioOutput: "ok" | "none";
  /**
   * Why playback stopped by itself, in words for the now-playing bar: the song or station could
   * not be played. Null until something fails, and cleared by the next thing anyone does.
   */
  lastError: string | null;
  /**
   * Set while a song is held because the music it lives on is not answering (a NAS gone quiet):
   * the words for the wall's note. It plays from its start as soon as the source answers.
   */
  waiting: string | null;
  /**
   * Where the queue now playing came from, as its cover knows it: "album:<id>", "playlist:<id>",
   * "station:<id>", "podcast:<showId>", "top20", "favourites"; null when nothing said. A cover shows ⏸
   * for its own play, not for one of its songs playing from elsewhere (the owner, 2026-10-27).
   */
  source: string | null;
  /** What sort of output is playing: a Sonos, an output on this machine, or none at all. */
  sinkKind: "sonos" | "local" | "none";
  /**
   * True while playing to an output with no volume of its own (an Echo): Shelf sends full level
   * and the volume is set on the speaker, so the slider is disabled.
   */
  volumeFixed: boolean;
  /** The loudest the speaker in use may go, 0.1..1 (1 = no limit). Set per speaker. */
  volumeMax: number;
  /** Shuffle: what is to come plays in a mixed order. Kept over a restart. */
  shuffle: boolean;
  /** Repeat: off, the whole queue round again, or the one song. Kept over a restart. */
  repeat: Repeat;
}

/** The wall's note while a song waits for its music to answer again. */
export const WAITING_FOR_MUSIC = "Waiting for the music connection\u2026";
/** The most a speaker never played to before starts at. */
const NEW_SPEAKER_MAX = 0.4;
/** A speaker's limit can be no lower than this, so a slip never makes it seem broken. */
const LOWEST_MAX = 0.1;
/** How often a held song's source is asked again. */
const RETRY_MS = 5_000;

/** What the bar says when the wall could not play what is loaded (Plan 3 Task 29). */
export const PLAY_FAILED = {
  track: "This song couldn't be played. The music library may be offline.",
  station: "This station isn't answering right now.",
  episode: "This episode couldn't be played. Its host may be down.",
} as const;

const streamPath = (workId: string): string => `/api/stream/${workId}`;

/**
 * Where the sink should actually fetch from. A library track comes from us; a station comes
 * from whoever runs it, and that URL travelled with the queue entry precisely so this is the
 * only place that has to know the difference.
 */
const sourceUrl = (t: QueueEntry): string => t.streamUrl ?? streamPath(t.workId);

/** What a sink that must describe its track needs to know. See sinks/types.ts. */
const sinkTrack = (t: QueueEntry): SinkTrack => ({
  workId: t.workId, title: t.title, artist: t.artist, album: t.album,
  durationS: t.durationS, live: t.live === true,
});

/** What a positional queue edit did. `conflict` = the entry there is not the one the caller saw. */
export type QueueEdit = "ok" | "conflict" | "invalid";

export function createPlayerService(deps: {
  db: Database;
  store: ReturnType<typeof createCatalogStore>;
  stars: Stars;
  playlists: ReturnType<typeof createPlaylists>;
  /** Absent where nothing has built a radio shelf yet; stations simply cannot be played. */
  stations?: ReturnType<typeof createStations>;
  /**
   * Re-resolves a station's bearer when the wall reports it could not play. Returns true when it
   * actually replaced the bearer, which is the signal to retry the load. Absent where there is no
   * directory to heal from; a station error is then simply left alone.
   */
  healStation?: (stationId: number) => Promise<boolean>;
  /** Absent where podcasts are not wired; episodes simply cannot be played. */
  podcasts?: Podcasts;
  sink: Sink;
  onChange: (state: PublicPlayerState) => void;
  /** The sink in use just changed (after the swap has settled). */
  onSinkChanged?: (sink: Sink) => void;
  /** Whether a song's music answers. Absent: a song that will not play is skipped, as before. */
  connection?: MusicConnection;
  log?: (message: string) => void;
  /** Tests only: the shuffle's dice, in [0, 1). */
  rand?: () => number;
}) {
  const { db, store, stars, playlists, stations, podcasts, healStation, onChange } = deps;
  // Mutable: the destination can change while the wall is running (P10).
  let sink: Sink = deps.sink;
  let state: PlayerState = EMPTY_STATE;
  let lastError: string | null = null;
  let lastLoadedWorkId: string | null = null;
  const log = deps.log ?? ((m: string) => console.log(m));
  // The song held while its source is not answering, and the timer that asks the source again.
  let waiting: { workId: string; source: string } | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  // Where the playing queue came from (PublicPlayerState.source): set by each play, kept by a queue.
  let source: string | null = null;
  let liveTitle: string | null = null;
  let liveArt: string | null = null;
  // The station load we have already tried to heal, so one failing stream triggers at most one
  // re-resolve rather than a loop -- a station a browser simply cannot decode (native HLS on
  // Chromium) would otherwise re-resolve on every retry forever.
  let healedFor: string | null = null;

  // Episode listening state for the current load: the last position written, and whether this
  // load has already crossed the played threshold (after which nothing more is saved).
  let lastSaved: { workId: string; positionS: number } | null = null;
  let playedFor: string | null = null;
  // Armed on a load that resumes above zero: a resumed episode's first position reports can be
  // stray near-zero values (a Sonos polls RelTime before its seek to the resume point lands, or
  // reports the split second between setURI and that seek). Ignored until a report actually
  // reaches close to the resume point, or a real seek clears it.
  let pendingResume: { workId: string; at: number } | null = null;
  // The song handed to the sink to follow on without a gap ("preload"), and whether the commit
  // under way is the queue moving on because a song ended (only then is that song already playing).
  let preloadedWorkId: string | null = null;
  let endedOnto = false;

  // Shuffle and repeat, kept in sync_state; and the queue's order before shuffle went on, so
  // turning it off puts it back (in memory only: after a restart off just leaves the order).
  const rand = deps.rand ?? Math.random;
  const flag = (key: string): string | undefined =>
    (db.prepare("SELECT value FROM sync_state WHERE key = ?").get(key) as { value: string } | undefined)?.value;
  const keepFlag = (key: string, value: string): void => {
    db.prepare("INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  };
  let shuffle = flag("player_shuffle") === "on";
  const storedRepeat = flag("player_repeat");
  let repeat: Repeat = storedRepeat === "all" || storedRepeat === "one" ? storedRepeat : "off";
  let unshuffled: QueueEntry[] | null = null;

  /** A new queue, mixed when shuffle is on: from the song asked for (`startAt`), else from anywhere. */
  function fresh(entries: QueueEntry[], startAt?: number): PlayerState {
    unshuffled = null;
    if (!shuffle || entries.length < 2) return replaceQueue(state, entries, startAt);
    unshuffled = entries;
    const mixed = startAt !== undefined
      ? [entries[startAt]!, ...shuffled(entries.filter((_, i) => i !== startAt), rand)]
      : shuffled(entries, rand);
    return replaceQueue(state, mixed);
  }

  /** A setting as stored, or its fallback; read each time, so a change applies at the next song. */
  const settingOf = (key: DisplaySettingKey): string => displaySetting(key,
    (db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value);

  /** Volume levelling for what is loaded: by album when an album plays, by song otherwise. */
  function levelling(): Levelling {
    const v = settingOf("volume_levelling");
    if (v === "off") return "no";
    if (v === "album" || v === "track") return v;
    return source?.startsWith("album:") ? "album" : "track";
  }

  /** Hand the sink the next song, so it runs on without a gap (gapless on, a sink that can). */
  function handOver(): void {
    if (sink.gapless !== true || settingOf("gapless") !== "on") return;
    const at = state.status === "stopped" ? null : afterThis(state, repeat);
    const next = at === null ? undefined : state.queue[at];
    const want = next && isLibrary(next) ? next : null;
    if ((want?.workId ?? null) === preloadedWorkId) return;
    preloadedWorkId = want?.workId ?? null;
    sink.send(want
      ? { type: "preload", streamUrl: sourceUrl(want), track: sinkTrack(want), levelling: levelling() }
      : { type: "preload" });
  }

  // Persisted beside the queue, so the wall comes back at the level it was left at. Read once
  // at construction and clamped, so a hand-edited or corrupt value can never hand the element
  // a volume outside 0..1.
  // Each speaker keeps its own level (player_volume:<name>), so headphones left loud do not
  // blast the room when the kitchen is chosen. One never used starts at the last level, but no
  // louder than NEW_SPEAKER_MAX.
  const storedVolume = (key: string): number | null => {
    const raw = (db.prepare("SELECT value FROM sync_state WHERE key = ?").get(key) as { value: string } | undefined)?.value;
    const n = raw === undefined ? NaN : Number(raw);
    return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null;
  };
  // Each speaker may also have a loudest level (player_volume_max:<name>), so a small speaker
  // or a sleeping child's room can never be turned up past it, from the wall or a phone.
  const readMax = (speaker: string): number => Math.max(LOWEST_MAX, storedVolume(`player_volume_max:${speaker}`) ?? 1);
  const readVolume = (speaker: string): number => Math.min(readMax(speaker),
    storedVolume(`player_volume:${speaker}`) ?? Math.min(storedVolume("player_volume") ?? 1, NEW_SPEAKER_MAX));
  const saveVolume = db.prepare("INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  let volumeMax = readMax(deps.sink.name);
  let volume = readVolume(deps.sink.name);

  function toPublic(s: PlayerState): PublicPlayerState {
    const track = current(s);
    return {
      status: s.status,
      positionS: s.positionS,
      index: s.index,
      current: track ? { ...track, streamPath: sourceUrl(track) } : null,
      queue: s.queue,
      sink: sink.name,
      liveTitle,
      liveArt,
      volume,
      audioOutput: sink.kind === "none" ? "none" : "ok",
      lastError,
      waiting: waiting ? WAITING_FOR_MUSIC : null,
      source,
      sinkKind: sink.kind ?? "sonos",
      volumeFixed: sink.volumeFixed?.() ?? false,
      volumeMax,
      shuffle,
      repeat,
    };
  }

  // Every commit persists the queue, so its statements are prepared once, not per commit.
  const delQueue = db.prepare("DELETE FROM queue");
  const insQueue = db.prepare("INSERT INTO queue (position, work_id, source) VALUES (?, ?, ?)");
  const setQueueIndex = db.prepare(
    "INSERT INTO sync_state (key, value) VALUES ('queue_index', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );
  const persistQueueTx = db.transaction((s: PlayerState) => {
    delQueue.run();
    s.queue.forEach((q, i) => insQueue.run(i, q.workId, "player"));
    setQueueIndex.run(String(s.index));
  });

  function persistQueue(s: PlayerState): void {
    persistQueueTx(s);
    saveSongPosition(s);
  }

  // Where the song in the queue had got to, so a restart -- a power cut included -- comes back
  // to the same point (episodes keep their own resume points). Written on every commit, and
  // every SAVE_EVERY_S of play in between.
  const setSongPosition = db.prepare(
    "INSERT INTO sync_state (key, value) VALUES ('queue_position', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );
  let songSavedAt = 0;
  function saveSongPosition(s: PlayerState): void {
    const track = current(s);
    const at = track && s.status !== "stopped" && episodeIdOf(track.workId) === null && track.live !== true
      ? Math.floor(s.positionS) : 0;
    setSongPosition.run(JSON.stringify({ workId: track?.workId ?? null, positionS: at }));
    songSavedAt = at;
  }
  /** The saved point of `workId` if it is the song that was saved, else 0. */
  function savedSongPosition(workId: string | undefined): number {
    const raw = (db.prepare("SELECT value FROM sync_state WHERE key = 'queue_position'").get() as { value: string } | undefined)?.value;
    try {
      const saved = raw ? JSON.parse(raw) as { workId?: unknown; positionS?: unknown } : null;
      return saved?.workId === workId && typeof saved?.positionS === "number" && saved.positionS > 0 ? saved.positionS : 0;
    } catch {
      return 0;
    }
  }

  /** Emits a sink command only when the track actually changed, so pause/seek don't reload. */
  function commit(nextState: PlayerState, opts: { silent?: boolean } = {}): void {
    // Anything anyone does next -- play, skip, pause, pick something else -- moves on from it.
    lastError = null;
    state = nextState;
    const track = current(state);
    // The wait ends when the held song is no longer what sits paused: played, skipped, stopped.
    if (waiting && (track?.workId !== waiting.workId || state.status !== "paused")) stopWaiting();
    // A song whose source the prober already has down is not handed to the sink: it would fail at
    // once and the queue would run on. It waits instead.
    if (!opts.silent && track && state.status === "playing" && track.workId !== lastLoadedWorkId) {
      const down = deps.connection?.knownDown(track.workId);
      if (down) { hold(track, down); return; }
    }

    if (!opts.silent) {
      if (track && track.workId !== lastLoadedWorkId) {
        // Whatever the last station was announcing is not what this one is playing.
        liveTitle = null;
        liveArt = null;
        // Every episode load resumes at its saved point, whichever way it was reached --
        // playing it directly, the queue advancing onto it, or "when an episode ends: next".
        // Centralised here so none of those paths can forget it.
        const epId = episodeIdOf(track.workId);
        if (epId !== null) {
          state = { ...state, positionS: resumePointOf(track.workId) };
          lastSaved = null;
          playedFor = null;
          pendingResume = state.positionS > 0 ? { workId: track.workId, at: state.positionS } : null;
        } else {
          pendingResume = null;
        }
        // A song that ended runs on into the one handed over: the sink is already playing it.
        if (!(endedOnto && track.workId === preloadedWorkId && state.status === "playing")) {
          sink.send({ type: "load", streamUrl: sourceUrl(track), positionS: state.positionS,
                      track: sinkTrack(track), levelling: levelling() });
        }
        preloadedWorkId = null; // a load clears what was handed over; a run-on used it up
        lastLoadedWorkId = track.workId;
      } else if (state.status === "paused") {
        sink.send({ type: "pause" });
      } else if (state.status === "playing") {
        sink.send({ type: "resume" });
      } else if (state.status === "stopped") {
        sink.send({ type: "stop" });
        lastLoadedWorkId = null;
      }
    }

    if (!opts.silent) handOver();
    persistQueue(state);
    onChange(toPublic(state));
  }

  function stopWaiting(): void {
    waiting = null;
    if (retry) clearTimeout(retry);
    retry = null;
  }

  /**
   * Hold `track` at its start because its music is not answering, rather than skip it and the
   * next and the next (shelf 2026-10-26). Says so once in the log, shows the wall's note, and
   * asks the source again every few seconds: the song plays the moment it answers.
   */
  function hold(track: QueueEntry, why: NotAnswering): void {
    if (waiting?.workId !== track.workId) {
      log(`player: "${track.title}" (${track.artist}) could not be read — ${why.source} is not answering (${why.error}); waiting for it`);
    }
    stopWaiting();
    lastError = null;
    state = { ...state, status: "paused", positionS: 0 };
    // The sink lets go of whatever it held; the song is handed to it afresh when it plays.
    sink.send({ type: "stop" });
    lastLoadedWorkId = null;
    waiting = { workId: track.workId, source: why.source };
    askAgain();
    persistQueue(state);
    onChange(toPublic(state));
  }

  function askAgain(): void {
    retry = setTimeout(() => {
      retry = null;
      const w = waiting;
      if (!w || !deps.connection) return;
      void deps.connection.check(w.workId).then((still) => {
        if (waiting !== w) return; // someone chose something else meanwhile
        if (still) { askAgain(); return; }
        log(`player: ${w.source} answered again — playing "${current(state)?.title ?? ""}"`);
        stopWaiting();
        if (current(state)?.workId === w.workId) commit({ ...state, status: "playing", positionS: 0 });
      });
    }, RETRY_MS);
    retry.unref?.();
  }

  /** The song has ended: on to what comes next (an episode by its own rules). */
  function endTrack(): void {
    if (isLive(state)) return;
    const track = current(state);
    const epId = track ? episodeIdOf(track.workId) : null;
    if (track && epId !== null && podcasts) {
      // Sonos fires this on any PLAYING/TRANSITIONING -> STOPPED change, including a dropped
      // stream or an unreachable host -- not only a real finish. Audio that stopped short of
      // the end has not been heard: keep its position, do not mark it played, and do not
      // advance, whatever the "when an episode ends" setting says.
      if (track.durationS !== null && !reachedPlayed(state.positionS, track.durationS)) {
        noteEpisodeProgress(true);
        commit(stopState(state));
        return;
      }
      if (playedFor !== track.workId) podcasts.setPlayed(epId, true);
      playedFor = track.workId;
      const mode = podcasts.onEnd();
      if (mode === "stop") { commit(stopState(state)); return; }
      if (mode === "next") {
        const nextEp = podcasts.nextEpisodeAfter(epId);
        const entries = nextEp ? entriesForEpisode(nextEp.id) : [];
        if (entries.length === 0) { commit(stopState(state)); return; }
        podcasts.markListened(nextEp!.id);
        // The resume point is applied centrally in `commit`.
        commit(nextTrack(queueNext(state, entries)));
        return;
      }
    }
    // A play counts when a song is heard to the end (the owner: "no point in counting half a song"),
    // and only then -- a skip, a stop or a failure never does. This is what the Recent shelf
    // and the Top 20 read. Library tracks only: a station is not an album, and episodes keep
    // their own played state. A Sonos reports an end on any drop to STOPPED, so the position
    // must have reached the finish too (the same "last 30 s or 95%" line as an episode).
    if (track && episodeIdOf(track.workId) === null && !track.workId.startsWith(STATION_PREFIX)
        && (track.durationS === null || track.durationS <= 0 || reachedPlayed(state.positionS, track.durationS))) {
      store.recordPlay(track.workId, sink.name);
    }
    // the same song again is a new load (unless it was handed over to run on into)
    if (repeat === "one") lastLoadedWorkId = null;
    endedOnto = true;
    try { commit(endedState(state, repeat)); } finally { endedOnto = false; }
}

  /**
   * The discs after this one when a set is stored as one album per disc ("Now 55 - CD 1",
   * "Now 55 - CD 2"): same album artist, same title once the disc marker is off, a higher disc,
   * in disc order. Playing disc 1 then plays the whole set; nothing for an ordinary album.
   */
  function laterDiscs(workId: string): string[] {
    const album = store.getAlbum(workId);
    if (!album) return [];
    const key = autoLookup(album);
    if (key.disc === null) return [];
    return store.listAlbums()
      .filter((a) => a.workId !== workId && a.missingSince === null && a.albumArtist === album.albumArtist)
      .map((a) => ({ a, k: autoLookup(a) }))
      .filter(({ k }) => k.disc !== null && k.disc > key.disc! && k.title === key.title)
      .sort((x, y) => x.k.disc! - y.k.disc!)
      .map(({ a }) => a.workId);
  }

  /** A library song (not a station or an episode), whose music may be away. */
  const isLibrary = (t: QueueEntry): boolean =>
    episodeIdOf(t.workId) === null && !t.workId.startsWith(STATION_PREFIX) && t.live !== true;

  function entriesForAlbum(albumWorkId: string, mode: "all" | "favourites"): QueueEntry[] {
    const album = store.getAlbum(albumWorkId);
    if (!album) return [];
    const starred = mode === "favourites" ? stars.starredIn(albumWorkId) : null;
    return store.listTracks(albumWorkId)
      .filter((t) => t.missingSince === null)
      .filter((t) => (starred ? starred.has(t.workId) : true))
      .map((t) => ({
        workId: t.workId, title: t.title, artist: t.artist,
        album: album.title, albumWorkId, durationS: t.durationS,
      }));
  }

  /**
   * A station as a queue entry: no duration, no end, and an address somewhere else entirely.
   * `album` carries the genre because that is the line the now-playing bar shows underneath,
   * and a station has no album to put there.
   */
  function entriesForStation(id: number): QueueEntry[] {
    const station = stations?.get(id);
    if (!station) return [];
    const bearer = station.bearers.find((b) => b.kind === "ip");
    // A station reachable only over DAB is a station this machine cannot play until a tuner
    // is fitted. Better to do nothing than to queue silence.
    if (!bearer) return [];
    return [{
      workId: `${STATION_PREFIX}${station.id}`,
      title: station.name,
      artist: station.genre ?? "Radio",
      album: station.countryCode ?? "",
      durationS: null,
      live: true,
      // Through the server for an ordinary stream, so its ICY metadata can be lifted out on
      // the way past -- a player exposes none of it. Straight to the player for a
      // manifest stream (HLS or DASH), which names its segments relative to its own URL:
      // proxying it repoints every one of them at this server and the station goes silent.
      // Neither format carries metadata, so nothing is lost by doing so.
      streamUrl: isManifest(bearer.url) ? bearer.url : `/api/radio/stream/${station.id}`,
    }];
  }

  /**
   * An episode as a queue entry. Streamed through the shelf (`/api/podcasts/episodes/<n>/audio`),
   * so the host's URL never reaches a client and a Sonos can be given a session URL for it. The
   * show's name sits where an album artist would; its author where the album would.
   */
  function entriesForEpisode(id: number): QueueEntry[] {
    const ep = podcasts?.episode(id);
    if (!ep) return [];
    const show = podcasts!.show(ep.showId);
    if (!show) return [];
    return [{
      workId: episodeWorkId(ep.id), title: ep.title, artist: show.title,
      album: show.author ?? "Podcast", durationS: ep.durationS, showId: show.id,
      streamUrl: `/api/podcasts/episodes/${ep.id}/audio`,
    }];
  }

  /** Where the current episode resumes from, or 0 for anything else. */
  function resumePointOf(workId: string | undefined): number {
    const id = workId === undefined ? null : episodeIdOf(workId);
    const ep = id === null ? null : podcasts?.episode(id);
    return ep ? resumeFrom(ep) : 0;
  }

  /**
   * Called after every position report, and forced on pause/stop: saves the resume point every
   * few seconds, and marks the episode played at the threshold (which clears the saved position;
   * nothing more is saved for this load).
   *
   * Only while actually playing (or, for the forced call, paused) -- never once stopped. Without
   * that a second Stop/Pause, or a poll that lands after one, would save the zero a stopped
   * state reports right over the position the first Stop just wrote. A pending resume also holds
   * off any save until a report actually reaches near the resume point (see `pendingResume`).
   */
  function noteEpisodeProgress(force = false): void {
    const track = current(state);
    const id = track ? episodeIdOf(track.workId) : null;
    if (!track || id === null || !podcasts || playedFor === track.workId) return;
    const statusOk = force ? state.status !== "stopped" : state.status === "playing";
    if (!statusOk) return;

    if (pendingResume?.workId === track.workId) {
      if (state.positionS < pendingResume.at - SAVE_EVERY_S) return;
      pendingResume = null;
    }

    if (reachedPlayed(state.positionS, track.durationS)) {
      podcasts.setPlayed(id, true);
      playedFor = track.workId;
      return;
    }
    const prev = lastSaved?.workId === track.workId ? lastSaved.positionS : null;
    if (!force && !shouldSave(state.positionS, prev)) return;
    podcasts.savePosition(id, state.positionS);
    lastSaved = { workId: track.workId, positionS: state.positionS };
  }

  const selTrackEntry = db.prepare(`
    SELECT t.work_id, t.title, t.artist, t.duration_s, a.title AS album,
           t.album_work_id AS album_work_id, t.missing_since
    FROM tracks t JOIN albums a ON a.work_id = t.album_work_id
    WHERE t.work_id = ?`);

  function entriesFor(workId: string, kind: "album" | "track" | "episode"): QueueEntry[] {
    if (kind === "album") return entriesForAlbum(workId, "all");
    if (kind === "episode") {
      const id = episodeIdOf(workId);
      return id === null ? [] : entriesForEpisode(id);
    }
    const row = selTrackEntry.get(workId) as
      { work_id: string; title: string; artist: string; duration_s: number;
        album: string; album_work_id: string; missing_since: string | null } | undefined;
    if (!row || row.missing_since !== null) return [];
    return [{
      workId: row.work_id, title: row.title, artist: row.artist,
      album: row.album, albumWorkId: row.album_work_id, durationS: row.duration_s,
    }];
  }

  return {
    getState: (): PublicPlayerState => toPublic(state),

    /** Broadcast the state again: something outside it (the sink's volume mode) changed. */
    refresh(): void { onChange(toPublic(state)); },

    playAlbum(workId: string, mode: "all" | "favourites"): void {
      const entries = mode === "all"
        ? [workId, ...laterDiscs(workId)].flatMap((id) => entriesForAlbum(id, "all"))
        : entriesForAlbum(workId, mode);
      if (entries.length === 0) return;
      source = `album:${workId}`;
      commit(fresh(entries));
    },

    /**
     * Plays a playlist in its own order.
     *
     * Album entries are expanded here rather than stored as tracks, which is what Task 11
     * decided and why: a playlist holding an album picks up tracks added to that album later,
     * where a snapshot of its tracks would not.
     *
     * `startAt` is the playlist row to start from, not a song: an album before it is many songs.
     * `song` is the song tapped inside that row's album (else its first). No `startAt`: Play all.
     */
    playPlaylist(playlistId: number, startAt?: number, song?: string): boolean {
      const entries: QueueEntry[] = [];
      let first = 0; // the queue's index of that row's first song
      for (const item of playlists.items(playlistId)) {
        const songs = item.kind === "album" ? entriesForAlbum(item.workId, "all") : entriesFor(item.workId, "track");
        if (item.position === startAt) first = entries.length + Math.max(songs.findIndex((e) => e.workId === song), 0);
        entries.push(...songs);
        if (startAt !== undefined && item.position < startAt) first = entries.length; // where the next row starts
      }
      if (entries.length === 0) return false;
      source = `playlist:${playlistId}`;
      lastLoadedWorkId = null; // the song already playing, tapped, starts again rather than runs on
      commit(fresh(entries, startAt === undefined ? undefined : Math.min(first, entries.length - 1)));
      return true;
    },

    /** Starts a station. Replaces the queue: nobody queues a thing that never ends. */
    playStation(id: number): boolean {
      const entries = entriesForStation(id);
      if (entries.length === 0) return false;
      stations?.markPlayed(id);
      healedFor = null; // A fresh start on this station is a fresh chance to heal it.
      source = `station:${id}`;
      commit(replaceQueue(state, entries));
      return true;
    },

    /** `from`: the list it was played from (a Top 20 or Starred Play all), if a cover said. */
    playTrack(workId: string, from: string | null = null): void {
      const entries = entriesFor(workId, "track");
      if (entries.length === 0) return;
      source = from;
      commit(replaceQueue(state, entries));
    },

    /**
     * Starts an episode where it was left off. Replaces the queue, as playing a track does.
     * The resume point is applied centrally in `commit`.
     */
    playEpisode(id: number): boolean {
      const entries = entriesForEpisode(id);
      if (entries.length === 0) return false;
      podcasts!.markListened(id);
      const showId = podcasts!.episode(id)?.showId;
      source = showId === undefined ? null : `podcast:${showId}`;
      commit(replaceQueue(state, entries));
      return true;
    },

    /** A show's cover ▶: its episode to play next (podcasts/next.ts). False: none to play. */
    playShow(showId: number): boolean {
      const ep = podcasts?.show(showId) ? episodeToPlay(podcasts.episodes(showId)) : null;
      return ep !== null && this.playEpisode(ep.id);
    },

    /** A show's cover, a long push on ▶: that episode queued last. False: none to queue. */
    queueShow(showId: number): boolean {
      let ep = podcasts?.show(showId) ? episodeToPlay(podcasts.episodes(showId)) : null;
      // the one it would play is already on: the one after it, or nothing
      if (ep && current(state)?.workId === `episode:${ep.id}`) ep = podcasts!.nextEpisodeAfter(ep.id);
      if (!ep) return false;
      const entries = entriesForEpisode(ep.id);
      if (entries.length === 0) return false;
      commit(queueLast(state, entries));
      return true;
    },

    /**
     * The episode ■ ("start over"): forget where it was left, so its next play starts from the
     * top and the show view offers Play rather than Resume. Not "played" -- it is still unheard.
     */
    forgetEpisodePlace(id: number): boolean {
      if (!podcasts?.episode(id)) return false;
      // Stopped first when it is the one playing, and without the usual save-on-stop -- otherwise
      // the player would write the place straight back. Once stopped, reports are not saved.
      if (current(state)?.workId === episodeWorkId(id)) commit(stopState(state));
      podcasts.savePosition(id, 0);
      return true;
    },

    /**
     * Unsubscribing from a show silences it if it is playing (its rows are gone), and always
     * drops every one of its episodes still sitting in the queue -- otherwise a dead episode
     * queued further down would be reached the moment the current track finishes.
     */
    stopIfShow(showId: number): void {
      if (current(state)?.showId === showId) { commit(replaceQueue(state, [])); return; }
      const queue = state.queue.filter((q) => q.showId !== showId);
      if (queue.length === state.queue.length) return;
      const removedBefore = state.queue.slice(0, state.index).filter((q) => q.showId === showId).length;
      commit({ ...state, queue, index: state.index - removedBefore }, { silent: true });
    },

    enqueue(workId: string, kind: "album" | "track" | "episode", where: "next" | "last"): void {
      const entries = entriesFor(workId, kind);
      if (entries.length === 0) return;
      commit(where === "next" ? queueNext(state, entries) : queueLast(state, entries));
    },

    /**
     * Removes the entry at an absolute queue position (the ✕ on a Play Queue row). Silent unless
     * it changed the current track -- removing an upcoming entry only rewrites the queue, but a ✕
     * on the playing track skips to the next (which needs a load), and emptying stops the sink.
     *
     * `workId` is what the caller saw at that position. A phone and the wall can edit at once,
     * and a position alone would then remove whatever slid into it.
     */
    removeFromQueue(position: number, workId?: string): QueueEdit {
      if (workId !== undefined && state.queue[position]?.workId !== workId) return "conflict";
      const beforeId = current(state)?.workId;
      const beforeStatus = state.status;
      const nextState = removeAt(state, position);
      const afterId = current(nextState)?.workId;
      commit(nextState, { silent: afterId === beforeId && nextState.status === beforeStatus });
      return "ok";
    },

    /** Reorders an upcoming entry. Always silent: the current track never changes. */
    moveInQueue(from: number, to: number, workId?: string): QueueEdit {
      if (workId !== undefined && state.queue[from]?.workId !== workId) return "conflict";
      const nextState = moveAt(state, from, to);
      if (nextState === state) return "invalid";
      commit(nextState, { silent: true });
      return "ok";
    },

    /** Empties the queue (the "Clear list" button); the sink is stopped. */
    clearQueue(): void { commit(clearQueueState(state)); },

    /**
     * Track ids the catalogue moved onto others: a library check fix moved what pointed at an
     * old row (its queue places among them) onto the real copy of the same file, and removed the
     * old row. The queue follows, or the next commit would write the old ids back, the next song
     * would not play (/api/stream knows no such track), and a play would be counted on nothing.
     *
     * Quiet: the song playing is the same file, so it goes on playing -- only its id changes, and
     * the load guard with it, so nothing is reloaded. Nobody did anything, so a reason the bar
     * shows is kept too.
     */
    followRepoint(moves: ReadonlyMap<string, string>): void {
      if (!state.queue.some((q) => moves.has(q.workId))) return;
      const moved = (workId: string): string => {
        let to = workId;
        for (let hops = 0; moves.has(to) && hops < moves.size; hops++) to = moves.get(to)!;
        return to;
      };
      const queue = state.queue.map((q) => {
        if (!moves.has(q.workId)) return q;
        const to = moved(q.workId);
        // the real copy's own entry (its album, for the spine that is playing), if it is playable
        return entriesFor(to, "track")[0] ?? { ...q, workId: to };
      });
      if (lastLoadedWorkId !== null) lastLoadedWorkId = moved(lastLoadedWorkId);
      state = { ...state, queue };
      persistQueue(state);
      onChange(toPublic(state));
    },

    pause(): void { noteEpisodeProgress(true); commit(pauseState(state)); },

    /**
     * Stops, keeping the queue. Distinct from pause: position returns to zero and the sink
     * is told to let go of the stream, so the wall is silent rather than holding a track
     * mid-way. The queue stays so the same album can be started again without rebuilding it.
     */
    stop(): void { noteEpisodeProgress(true); commit(stopState(state)); },
    resume(): void { commit(resumeState(state)); },
    // a skip moves on even on repeat one; repeat all goes round
    next(): void { commit(nextTrack(state, repeat === "all" ? "all" : "off")); },

    /** Shuffle on mixes what is to come; off puts it back in the order it had. */
    setShuffle(on: boolean): void {
      if (on === shuffle) return;
      shuffle = on;
      keepFlag("player_shuffle", on ? "on" : "off");
      if (on) {
        unshuffled = [...state.queue];
        state = shuffleUpcoming(state, rand);
      } else if (unshuffled) {
        state = unshuffle(state, unshuffled);
        unshuffled = null;
      }
      persistQueue(state);
      handOver();
      onChange(toPublic(state));
    },

    setRepeat(mode: Repeat): void {
      if (mode === repeat) return;
      repeat = mode;
      keepFlag("player_repeat", mode);
      handOver();
      onChange(toPublic(state));
    },
    previous(): void { commit(prevState(state)); },

    seek(positionS: number): void {
      const sought = seekState(state, positionS);
      // Unchanged means the state machine refused -- nothing playing, or a live stream with
      // nowhere to seek to. Sending the sink a seek anyway would ask a station to move a
      // playhead it does not have.
      if (sought === state) return;
      state = sought;
      // A deliberate scrub overrides whatever the resume guard was waiting for -- including a
      // scrub back to zero, which must be allowed to save as zero.
      const track = current(state);
      if (track && pendingResume?.workId === track.workId) pendingResume = null;
      sink.send({ type: "seek", positionS: state.positionS });
      saveSongPosition(state);
      onChange(toPublic(state));
    },

    /**
     * Stops if the station given is the one playing.
     *
     * Forgetting the station you are listening to should silence it rather than leave the
     * player pointing at a row that no longer exists. It also closes a real identity hole:
     * SQLite reuses a deleted row's id, so a ghost `station:3` in the player state would
     * claim to be whichever station next took that id.
     */
    stopIfStation(stationId: number): void {
      if (current(state)?.workId !== `${STATION_PREFIX}${stationId}`) return;
      commit(replaceQueue(state, []));
    },

    /**
     * A title a station announced. Ignored unless that station is the one playing -- a stream
     * that is still being read after the listener moved on must not relabel what replaced it.
     */
    setLiveTitle(stationId: number, title: string | null): void {
      if (current(state)?.workId !== `${STATION_PREFIX}${stationId}`) return;
      if (liveTitle === title) return;
      liveTitle = title;
      onChange(toPublic(state));
    },

    /**
     * The proxy path to the current track's artwork. Same guard as `setLiveTitle`: ignored
     * unless that station is the one playing, so a lagging poll cannot relabel what replaced it.
     */
    setLiveArt(stationId: number, path: string | null): void {
      if (current(state)?.workId !== `${STATION_PREFIX}${stationId}`) return;
      if (liveArt === path) return;
      liveArt = path;
      onChange(toPublic(state));
    },

    /**
     * Sets the output level, 0..1. Persisted, broadcast, and applied by the sink to its output.
     */
    setVolume(level: number): void {
      const clamped = Math.min(volumeMax, Math.max(0, level));
      if (clamped === volume) return;
      volume = clamped;
      saveVolume.run("player_volume", String(clamped));
      saveVolume.run(`player_volume:${sink.name}`, String(clamped));
      void sink.setVolume?.(clamped);
      onChange(toPublic(state));
    },

    /**
     * Sets the loudest the speaker in use may go (0.1..1), kept for that speaker. A level already
     * above it is turned down to it.
     */
    setVolumeMax(level: number): void {
      const max = Math.min(1, Math.max(LOWEST_MAX, level));
      volumeMax = max;
      saveVolume.run(`player_volume_max:${sink.name}`, String(max));
      if (volume > max) {
        volume = max;
        saveVolume.run(`player_volume:${sink.name}`, String(max));
        void sink.setVolume?.(max);
      }
      onChange(toPublic(state));
    },

    /** Position updates from the sink. Never triggers a reload. */
    reportPosition(positionS: number): void {
      state = reportPositionState(state, positionS);
      noteEpisodeProgress();
      if (Math.abs(state.positionS - songSavedAt) >= SAVE_EVERY_S) saveSongPosition(state);
      onChange(toPublic(state));
    },

    /**
     * A live stream reports this when its connection drops, not when it finishes, so the
     * queue must not advance. Reconnecting to the station is the sink's job and arrives with
     * the station source, so there is deliberately nothing to do here yet.
     * An episode's end follows the podcasts "When an episode ends" setting.
     */
    trackEnded(): void | Promise<void> {
      const track = current(state);
      // Ended well short of its end: a song that would not load ends at once. Its music is asked
      // first, and if it is not answering the song waits rather than the queue running on.
      if (deps.connection && track && isLibrary(track) && track.durationS !== null && track.durationS > 0
          && !reachedPlayed(state.positionS, track.durationS)) {
        const at = Math.round(state.positionS);
        return deps.connection.check(track.workId).then((down) => {
          if (current(state)?.workId !== track.workId) return; // moved on meanwhile
          if (down) { hold(track, down); return; }
          log(`player: "${track.title}" (${track.artist}) stopped at ${at} s of ${Math.round(track.durationS!)} s; its music answers, so on to the next`);
          // its file may be cut short: the library check lists it (library/cutShort.ts)
          noteEndedEarly(db, track.workId, at, track.durationS!);
          endTrack();
        });
      }
      // heard to its end: whatever stopped it before, it is whole now
      if (track && isLibrary(track) && track.durationS !== null && reachedPlayed(state.positionS, track.durationS)) {
        clearEndedEarly(db, track.workId);
      }
      endTrack();
    },

    /**
     * The wall could not play what is loaded. Only actioned for a station, and only to fix a
     * rotted bearer: the healer re-probes and, if the current URL really is dead, re-resolves it
     * from the directory (the same repair the boot sweep does). On a fresh bearer the station is
     * reloaded so it plays without anyone touching it. At most one heal per load -- a station the
     * browser cannot decode for other reasons must not spin re-resolving forever. A library track
     * failing is not a bearer problem, so it is left for the normal end-of-track handling.
     */
    async reportStreamError(): Promise<void> {
      const track = current(state);
      if (!track || state.status === "stopped") return;
      const stationId = stationIdOf(track.workId);
      if (stationId !== null && healStation !== undefined && healedFor !== track.workId) {
        healedFor = track.workId;
        const healed = await healStation(stationId);
        const entries = healed ? entriesForStation(stationId) : [];
        if (entries.length > 0 && current(state)?.workId === track.workId) {
          // Same work id, new URL -- clear the guard so commit actually re-issues the load.
          lastLoadedWorkId = null;
          commit(replaceQueue(state, entries, state.index));
          return;
        }
      }
      // Moved on (or stopped) while the healer was out: the failure belonged to what was playing then.
      // Read through a function: TypeScript would otherwise keep the pre-await narrowing of `state`.
      const now = (): PlayerState => state;
      if (current(now())?.workId !== track.workId || now().status === "stopped") return;
      // A song whose music is not answering is not unplayable: it waits for it.
      if (deps.connection && isLibrary(track)) {
        const down = await deps.connection.check(track.workId);
        if (current(now())?.workId !== track.workId || now().status === "stopped") return;
        if (down) { hold(track, down); return; }
        log(`player: "${track.title}" (${track.artist}) could not be played; its music answers, so paused`);
      }

      // Could not play, and nothing left to try. Pause rather than stop -- the queue is what
      // someone chose, and losing it is worse than a quiet room -- and say why, instead of
      // showing "playing" over silence. Pressing play tries again: the load guard is cleared so
      // the sink is handed the track afresh rather than told to resume a dead element.
      commit(pauseState(state));
      lastLoadedWorkId = null;
      lastError = stationId !== null ? PLAY_FAILED.station
        : episodeIdOf(track.workId) !== null ? PLAY_FAILED.episode : PLAY_FAILED.track;
      onChange(toPublic(state));
    },

    /**
     * The output went away under us -- a Bluetooth speaker switched off, or its player died.
     * Pause where we are (the queue and place are what someone chose) and say why. The load guard
     * is cleared so play hands the sink the track afresh, which is what reconnects the speaker.
     */
    reportOutputLost(reason: string): void {
      if (state.status === "playing") commit(pauseState(state));
      // Cleared even when already paused: the sink has let go of its player, so play must load
      // afresh (which reconnects) rather than resume something that no longer exists.
      lastLoadedWorkId = null;
      lastError = reason;
      onChange(toPublic(state));
    },

    /**
     * Change where the sound comes out, carrying what is playing across.
     *
     * The old sink is told to stop and then let go of whatever it held; the new one is brought
     * up to date -- volume, then the current track at the position it had reached -- so switching
     * mid-album continues rather than restarts. `lastLoadedWorkId` is cleared first because it
     * records what *a* sink was told, and the new one has been told nothing.
     */
    async setSink(next: Sink): Promise<void> {
      if (next === sink) return;
      const previous = sink;
      previous.send({ type: "stop" });
      await previous.close?.();

      sink = next;
      lastLoadedWorkId = null;
      preloadedWorkId = null;
      volumeMax = readMax(next.name);
      volume = readVolume(next.name);
      await next.setVolume?.(volume);

      const track = current(state);
      if (track) {
        next.send({
          type: "load", streamUrl: sourceUrl(track), positionS: state.positionS,
          track: sinkTrack(track),
        });
        lastLoadedWorkId = track.workId;
        if (state.status !== "playing") next.send({ type: "pause" });
      }
      deps.onSinkChanged?.(next);
      onChange(toPublic(state));
    },

    /**
     * Silence the room on the way out, and wait until it actually is silent.
     *
     * Nothing in this process decodes audio. A local output's sound is in its own mpv and a
     * Sonos's lives in the speaker, and neither of them notices this process ending -- a
     * manifest station is the clearest case, because the player fetches it from the
     * broadcaster and the server was never in the path at all. So stopping has to be said
     * out loud before the process goes.
     *
     * Awaited rather than fired: `stop` reaches a networked sink through a promise chain, and
     * an exit that runs first would cut the SOAP call off mid-flight and leave the speaker
     * playing a URL this server is no longer alive to serve. `close` is what waits for that
     * chain to drain -- and, for a Sonos, what revokes the media session.
     *
     * The queue survives, because `stop` keeps it. The wall comes back to the same album.
     */
    async shutdown(): Promise<void> {
      const was = state;
      commit(stopState(state));
      saveSongPosition(was); // stopping zeroes it; the restart wants where the song was
      await sink.close?.();
    },

    /**
     * Rebuilds the queue after a restart. Deliberately comes back paused — a wall
     * display that starts blasting music when the power returns is not what anyone wants.
     */
    restore(): void {
      const rows = db.prepare("SELECT work_id FROM queue ORDER BY position").all() as { work_id: string }[];
      if (rows.length === 0) return;
      const entries = rows.flatMap((r) => {
        const stationId = stationIdOf(r.work_id);
        if (stationId !== null) return entriesForStation(stationId);
        const episodeId = episodeIdOf(r.work_id);
        if (episodeId !== null) return entriesForEpisode(episodeId);
        return entriesFor(r.work_id, "track");
      });
      if (entries.length === 0) return;
      const savedIndex = Number(
        (db.prepare("SELECT value FROM sync_state WHERE key = 'queue_index'").get() as { value: string } | undefined)?.value ?? "0",
      );
      const restored = replaceQueue(state, entries, savedIndex);
      const resumeWorkId = current(restored)?.workId;
      const at = resumeWorkId !== undefined && episodeIdOf(resumeWorkId) !== null ? resumePointOf(resumeWorkId) : savedSongPosition(resumeWorkId);
      state = { ...restored, status: "paused", positionS: at };
      lastLoadedWorkId = current(state)?.workId ?? null;
      // restore() bypasses commit(), so its episode bookkeeping is repeated here.
      if (resumeWorkId !== undefined && episodeIdOf(resumeWorkId) !== null) {
        lastSaved = null;
        playedFor = null;
        pendingResume = state.positionS > 0 ? { workId: resumeWorkId, at: state.positionS } : null;
      } else {
        pendingResume = null;
      }
      onChange(toPublic(state));
    },
  };
}
