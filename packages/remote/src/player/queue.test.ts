import { describe, expect, it } from "vitest";
import { upcoming } from "./queue.js";
import type { QueueEntry } from "../api.js";

const t = (n: number): QueueEntry => ({ workId: `w${n}`, title: `T${n}`, artist: "A", album: "Alb", durationS: 100 });
const q = [t(1), t(2), t(3), t(4)];

describe("upcoming — what is left to play", () => {
  it("is the current track and everything after it", () => {
    expect(upcoming({ queue: q, index: 0, status: "playing" }).map((e) => e.workId))
      .toEqual(["w1", "w2", "w3", "w4"]);
  });

  it("drops the tracks that have already finished as the index advances", () => {
    expect(upcoming({ queue: q, index: 2, status: "playing" }).map((e) => e.workId))
      .toEqual(["w3", "w4"]);
  });

  it("still shows the queue when stopped — a one-off list being built before play", () => {
    expect(upcoming({ queue: q, index: 0, status: "stopped" }).map((e) => e.workId))
      .toEqual(["w1", "w2", "w3", "w4"]);
  });

  it("is just the last track on the final one", () => {
    expect(upcoming({ queue: q, index: 3, status: "paused" }).map((e) => e.workId)).toEqual(["w4"]);
  });
});
