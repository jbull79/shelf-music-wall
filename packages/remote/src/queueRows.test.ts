import { describe, expect, it } from "vitest";
import { moveFor, queueRows } from "./queueRows.js";

const e = (id: string) => ({ workId: id, title: id, artist: "A", album: "B", durationS: 1 });
const player = { status: "playing" as const, index: 1, queue: [e("a"), e("b"), e("c"), e("d")] };

describe("queue rows", () => {
  it("starts at the current track, with absolute positions", () => {
    expect(queueRows(player).map((r) => [r.entry.workId, r.position, r.current]))
      .toEqual([["b", 1, true], ["c", 2, false], ["d", 3, false]]);
  });

  it("maps a drag to absolute positions and the workId the user saw", () => {
    expect(moveFor(queueRows(player), 2, 1)).toEqual({ from: 3, to: 2, workId: "d" });
  });

  it("never drags the current track, nor drops above it", () => {
    const rows = queueRows(player);
    expect(moveFor(rows, 0, 2)).toBeNull();
    expect(moveFor(rows, 2, 0)).toEqual({ from: 3, to: 2, workId: "d" });
  });

  it("treats a drop in place as nothing", () => {
    expect(moveFor(queueRows(player), 1, 1)).toBeNull();
  });
});
