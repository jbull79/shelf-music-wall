import type { PlayerState, QueueEntry } from "./api.js";
import { upcoming } from "./player/queue.js";

export interface QueueRow { entry: QueueEntry; position: number; current: boolean }

/** The queue from the current track on, each row carrying its absolute position (as QueueView does). */
export function queueRows(p: Pick<PlayerState, "queue" | "index" | "status">): QueueRow[] {
  const base = Math.max(0, p.index);
  return upcoming(p).map((entry, i) => ({ entry, position: base + i, current: i === 0 }));
}

/** A drag from row to row, as the server's move body. The current track neither moves nor is displaced. */
export function moveFor(rows: QueueRow[], fromRow: number, toRow: number): { from: number; to: number; workId: string } | null {
  const from = rows[fromRow];
  if (!from || from.current) return null;
  const target = Math.min(rows.length - 1, Math.max(1, toRow));
  if (target === fromRow) return null;
  return { from: from.position, to: rows[target]!.position, workId: from.entry.workId };
}
