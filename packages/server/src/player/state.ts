/**
 * The player as pure data. Every function takes a state and returns a new one; nothing here
 * touches a sink, a socket or the database, which is what makes the awkward cases (previous
 * near the start of a track, a queue that runs out) testable without any of that machinery.
 *
 * The invariant every transition must preserve: `status === "playing"` implies `current()`
 * returns a track. A state that claims to be playing nothing is one both the sink and the UI
 * would have to special-case forever.
 */
export interface QueueEntry {
  workId: string; title: string; artist: string; album: string;
  /**
   * Null for a live stream, which has no length. Nothing may divide by, clamp to or display
   * this without checking it first.
   */
  durationS: number | null;
  /**
   * A live stream: never ends, cannot be sought, and reports "ended" only when its connection
   * drops. Carried as its own flag rather than inferred from `durationS === null` so that each
   * transition below says what it means. A live entry must have `durationS: null`.
   */
  live?: boolean;
  /**
   * The album this track belongs to, so the shelf can mark the spine that is playing. Absent
   * for a station, which is its own shelf item and matches on `workId` directly.
   */
  albumWorkId?: string;
  /**
   * The podcast show this episode belongs to, so the shelf can mark the show's spine
   * (`podcast:<showId>`). Absent for everything that is not an episode.
   */
  showId?: number;
  /**
   * Where the audio actually is. Absent for anything in the library, which we serve ourselves
   * from `/api/stream/<workId>`; set for a station, whose audio comes from someone else's
   * server entirely. The one place Shelf plays from a host it did not choose (spec §7.6).
   */
  streamUrl?: string;
}

export interface PlayerState {
  status: "stopped" | "playing" | "paused";
  queue: QueueEntry[];
  index: number;
  positionS: number;
}

export const EMPTY_STATE: PlayerState = { status: "stopped", queue: [], index: -1, positionS: 0 };

/** Pressing previous within this many seconds goes back a track; after it, restarts. */
const PREVIOUS_RESTART_THRESHOLD_S = 3;

export function current(s: PlayerState): QueueEntry | null {
  return s.index >= 0 && s.index < s.queue.length ? s.queue[s.index]! : null;
}

/** True when the entry playing now is a stream with no end, and so nothing to scrub through. */
export function isLive(s: PlayerState): boolean {
  return current(s)?.live === true;
}

export function replaceQueue(s: PlayerState, entries: QueueEntry[], startAt = 0): PlayerState {
  if (entries.length === 0) return { status: "stopped", queue: [], index: -1, positionS: 0 };
  const index = Math.min(Math.max(startAt, 0), entries.length - 1);
  return { status: "playing", queue: [...entries], index, positionS: 0 };
}

function startIfIdle(s: PlayerState, queue: QueueEntry[]): PlayerState {
  if (s.status !== "stopped" || s.index >= 0) return { ...s, queue };
  return queue.length === 0 ? { ...s, queue } : { status: "playing", queue, index: 0, positionS: 0 };
}

export function queueNext(s: PlayerState, entries: QueueEntry[]): PlayerState {
  if (entries.length === 0) return s;
  const at = s.index < 0 ? s.queue.length : s.index + 1;
  const queue = [...s.queue.slice(0, at), ...entries, ...s.queue.slice(at)];
  return startIfIdle(s, queue);
}

export function queueLast(s: PlayerState, entries: QueueEntry[]): PlayerState {
  if (entries.length === 0) return s;
  return startIfIdle(s, [...s.queue, ...entries]);
}

/**
 * Removes the entry at an absolute queue position -- the ✕ on a Play Queue row.
 *
 * Removing an entry before the current one shifts the index back so the same track stays
 * current. Removing the current entry leaves the index pointing at what was next (the service
 * then loads it, so a ✕ on the playing track skips to the next). Emptying the queue stops.
 */
export function removeAt(s: PlayerState, pos: number): PlayerState {
  if (pos < 0 || pos >= s.queue.length) return s;
  const queue = [...s.queue.slice(0, pos), ...s.queue.slice(pos + 1)];
  if (queue.length === 0) return { ...s, queue, index: 0, status: "stopped", positionS: 0 };
  let index = pos < s.index ? s.index - 1 : s.index;
  if (index >= queue.length) index = queue.length - 1;
  const positionS = pos === s.index ? 0 : s.positionS;
  return { ...s, queue, index, positionS };
}

/**
 * Moves the entry at absolute position `from` to `to` (a drag in the phone's queue).
 *
 * Only upcoming entries move. The current track and anything already played stay where they
 * are, so a reorder can never make the playhead jump. `to` is clamped into the upcoming range.
 * A refused move returns `s` itself, which is how callers tell "nothing happened".
 */
export function moveAt(s: PlayerState, from: number, to: number): PlayerState {
  const first = Math.max(0, s.index) + 1;
  if (from < first || from >= s.queue.length) return s;
  const target = Math.min(s.queue.length - 1, Math.max(first, to));
  if (target === from) return s;
  const queue = [...s.queue];
  const [moved] = queue.splice(from, 1);
  queue.splice(target, 0, moved!);
  return { ...s, queue };
}

/** Empties the whole queue -- the "Clear list" button. Stops, because there is nothing left. */
export function clearQueue(s: PlayerState): PlayerState {
  return { ...s, queue: [], index: 0, status: "stopped", positionS: 0 };
}

export function pause(s: PlayerState): PlayerState {
  return s.status === "playing" ? { ...s, status: "paused" } : s;
}

export function resume(s: PlayerState): PlayerState {
  if (s.status === "paused") return { ...s, status: "playing" };
  // Pressing play on a queue that was built while stopped (a one-off list assembled with
  // "Queue next/last" before anything played) starts it from the current entry.
  if (s.status === "stopped" && current(s) !== null) return { ...s, status: "playing" };
  return s;
}

export function stop(s: PlayerState): PlayerState {
  return { ...s, status: "stopped", positionS: 0 };
}

/** Repeat: off, the whole queue round again, or the one song again. */
export type Repeat = "off" | "all" | "one";

/** A skip on. Repeat all goes round to the first song; "one" still moves on (a skip is a skip). */
export function next(s: PlayerState, repeat: Repeat = "off"): PlayerState {
  const at = s.index + 1;
  if (at >= s.queue.length) {
    if (repeat === "all" && s.queue.length > 0) return { ...s, status: "playing", index: 0, positionS: 0 };
    return { ...s, status: "stopped", positionS: 0 };
  }
  return { ...s, status: "playing", index: at, positionS: 0 };
}

/** The queue index that plays when this song ends by itself, or null: nothing does. */
export function afterThis(s: PlayerState, repeat: Repeat): number | null {
  if (s.index < 0 || s.index >= s.queue.length) return null;
  if (repeat === "one") return s.index;
  if (s.index + 1 < s.queue.length) return s.index + 1;
  return repeat === "all" ? 0 : null;
}

/** Fisher-Yates over a copy, with `rand` in [0, 1). */
export function shuffled<T>(xs: readonly T[], rand: () => number): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Shuffle what is still to come; the playing song and those already played stay where they are. */
export function shuffleUpcoming(s: PlayerState, rand: () => number): PlayerState {
  const at = Math.max(s.index, -1) + 1;
  return { ...s, queue: [...s.queue.slice(0, at), ...shuffled(s.queue.slice(at), rand)] };
}

/**
 * Shuffle off: what is still to come goes back into `original`'s order (entries are matched by
 * identity), and anything queued since shuffle went on follows it. Played and playing stay.
 */
export function unshuffle(s: PlayerState, original: readonly QueueEntry[]): PlayerState {
  const at = Math.max(s.index, -1) + 1;
  const upcoming = new Set(s.queue.slice(at));
  const known = original.filter((q) => upcoming.has(q));
  const knownSet = new Set(known);
  const added = s.queue.slice(at).filter((q) => !knownSet.has(q));
  return { ...s, queue: [...s.queue.slice(0, at), ...known, ...added] };
}

export function previous(s: PlayerState): PlayerState {
  // Nothing to go back to, and nothing to restart. Clamping to index 0 here would produce a
  // "playing" state pointing into an empty queue.
  const track = current(s);
  if (track === null) return s;
  // Restarting a live stream means nothing -- there is no start to go back to -- so on a
  // station previous always means the previous entry, however long it has been playing.
  if (track.live !== true && s.positionS > PREVIOUS_RESTART_THRESHOLD_S) return { ...s, positionS: 0 };
  const at = Math.max(s.index - 1, 0);
  return { ...s, status: s.status === "stopped" ? "playing" : s.status, index: at, positionS: 0 };
}

/**
 * A seek the listener asked for. Refused outright on a live stream: there is no length to
 * clamp against, and clamping to a null duration would snap the position to zero instead.
 * Returns the state unchanged when it refuses, which is how the service knows not to send
 * the sink a seek command for something that cannot honour one.
 */
export function seek(s: PlayerState, positionS: number): PlayerState {
  const track = current(s);
  if (track === null || track.live === true || track.durationS === null) return s;
  return { ...s, positionS: Math.min(Math.max(positionS, 0), track.durationS) };
}

/**
 * Position reported by whichever client is doing the decoding. Distinct from `seek`, which is
 * an instruction: this one is an observation, and a live stream has one worth keeping even
 * though it cannot be sought -- how long the station has been playing. Unbounded there,
 * because there is no duration to bound it with.
 */
export function reportPosition(s: PlayerState, positionS: number): PlayerState {
  const track = current(s);
  if (track === null) return s;
  const at = Math.max(positionS, 0);
  if (track.live === true || track.durationS === null) return { ...s, positionS: at };
  return { ...s, positionS: Math.min(at, track.durationS) };
}

/**
 * The sink reporting that the stream stopped producing samples.
 *
 * For a track that means it finished, so advance. For a live stream it means the connection
 * dropped -- the station has not ended and never will -- and advancing on that would skip
 * through a queue the listener did not build every time the network hiccuped. Reconnecting is
 * the sink's business, not the state machine's.
 */
export function trackEnded(s: PlayerState, repeat: Repeat = "off"): PlayerState {
  if (isLive(s)) return s;
  if (repeat === "one" && current(s) !== null) return { ...s, status: "playing", positionS: 0 };
  return next(s, repeat);
}
