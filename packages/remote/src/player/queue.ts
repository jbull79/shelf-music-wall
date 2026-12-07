import type { PlayerState, QueueEntry } from "../api.js";

/**
 * What is left to play: the queue from the current track onward.
 *
 * The whole point of the "Up Next" list is that a finished track drops off it — and that falls
 * out for free from the server-authoritative index. The queue array keeps every entry (so
 * "previous" still works), but everything before `index` has already played, so the list shows
 * `queue.slice(index)`: the current track at the top, the rest below. As the index advances,
 * the top drops away. Empty when stopped — there is nothing left to play.
 */
export function upcoming(player: Pick<PlayerState, "queue" | "index" | "status">): QueueEntry[] {
  // Shown while stopped too: a queue built with "Queue next/last" before pressing play is a
  // one-off playlist in the making, and it must be visible as it is assembled.
  return player.queue.slice(Math.max(0, player.index));
}
