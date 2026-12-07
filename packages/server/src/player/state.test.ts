import { describe, expect, it } from "vitest";
import {
  EMPTY_STATE, current, isLive, moveAt, next, pause, previous, queueLast, queueNext,
  removeAt, clearQueue, replaceQueue, reportPosition, resume, seek, stop, trackEnded, type QueueEntry,
  afterThis, shuffleUpcoming, unshuffle,
} from "./state.js";

const e = (id: string): QueueEntry => ({
  workId: id, title: id, artist: "A", album: "B", durationS: 200,
});

/** A station: no length, no end, nowhere to seek to. */
const live = (id: string): QueueEntry => ({
  workId: id, title: id, artist: "Station", album: "Live", durationS: null, live: true,
});

describe("player state", () => {
  it("starts stopped and empty", () => {
    expect(EMPTY_STATE).toMatchObject({ status: "stopped", index: -1, positionS: 0 });
    expect(current(EMPTY_STATE)).toBeNull();
  });

  it("replaceQueue starts playing the first entry", () => {
    const s = replaceQueue(EMPTY_STATE, [e("a"), e("b")]);
    expect(s.status).toBe("playing");
    expect(current(s)!.workId).toBe("a");
    expect(s.positionS).toBe(0);
  });

  it("replaceQueue can start at a chosen index", () => {
    const s = replaceQueue(EMPTY_STATE, [e("a"), e("b"), e("c")], 2);
    expect(current(s)!.workId).toBe("c");
  });

  it("replaceQueue with an empty list stops", () => {
    const playing = replaceQueue(EMPTY_STATE, [e("a")]);
    const s = replaceQueue(playing, []);
    expect(s).toMatchObject({ status: "stopped", index: -1 });
  });

  it("queueNext inserts after the current track without interrupting it", () => {
    const s = queueNext(replaceQueue(EMPTY_STATE, [e("a"), e("z")]), [e("b")]);
    expect(s.queue.map((q) => q.workId)).toEqual(["a", "b", "z"]);
    expect(current(s)!.workId).toBe("a");
    expect(s.status).toBe("playing");
  });

  it("queueLast appends to the end", () => {
    const s = queueLast(replaceQueue(EMPTY_STATE, [e("a")]), [e("b"), e("c")]);
    expect(s.queue.map((q) => q.workId)).toEqual(["a", "b", "c"]);
  });

  it("queueing into a stopped empty player starts playback", () => {
    const s = queueLast(EMPTY_STATE, [e("a")]);
    expect(s.status).toBe("playing");
    expect(current(s)!.workId).toBe("a");
  });

  it("pause and resume preserve position", () => {
    const p = seek(replaceQueue(EMPTY_STATE, [e("a")]), 42);
    const paused = pause(p);
    expect(paused).toMatchObject({ status: "paused", positionS: 42 });
    expect(resume(paused)).toMatchObject({ status: "playing", positionS: 42 });
  });

  it("resume on an empty stopped player does nothing", () => {
    expect(resume(EMPTY_STATE).status).toBe("stopped");
  });

  it("removeAt drops an upcoming entry and keeps the current one", () => {
    const s = { ...replaceQueue(EMPTY_STATE, [e("a"), e("b"), e("c")]), index: 1 };
    const r = removeAt(s, 2); // remove "c", current stays "b"
    expect(r.queue.map((x) => x.workId)).toEqual(["a", "b"]);
    expect(current(r)!.workId).toBe("b");
  });

  it("removeAt before the current shifts the index so current is unchanged", () => {
    const s = { ...replaceQueue(EMPTY_STATE, [e("a"), e("b"), e("c")]), index: 2 };
    const r = removeAt(s, 0); // remove "a"; current was "c"
    expect(r.queue.map((x) => x.workId)).toEqual(["b", "c"]);
    expect(current(r)!.workId).toBe("c");
  });

  it("removeAt on the last remaining entry stops with an empty queue", () => {
    const r = removeAt(replaceQueue(EMPTY_STATE, [e("a")]), 0);
    expect(r).toMatchObject({ status: "stopped", queue: [] });
  });

  it("clearQueue empties and stops", () => {
    const r = clearQueue(replaceQueue(EMPTY_STATE, [e("a"), e("b")]));
    expect(r).toMatchObject({ status: "stopped", queue: [] });
  });

  it("resume starts a queue built while stopped (a one-off list)", () => {
    // Build a queue, stop, then press play: it starts from the current entry.
    const built = stop(replaceQueue(EMPTY_STATE, [e("a"), e("b")]));
    expect(built.status).toBe("stopped");
    const started = resume(built);
    expect(started.status).toBe("playing");
    expect(current(started)!.workId).toBe("a");
  });

  it("next advances and resets position", () => {
    const s = next(seek(replaceQueue(EMPTY_STATE, [e("a"), e("b")]), 90));
    expect(current(s)!.workId).toBe("b");
    expect(s.positionS).toBe(0);
  });

  it("next past the end stops but keeps the queue", () => {
    const s = next(replaceQueue(EMPTY_STATE, [e("a")]));
    expect(s.status).toBe("stopped");
    expect(s.queue).toHaveLength(1);
  });

  it("previous restarts the track when past three seconds", () => {
    const s = previous(seek(replaceQueue(EMPTY_STATE, [e("a"), e("b")], 1), 10));
    expect(current(s)!.workId).toBe("b");
    expect(s.positionS).toBe(0);
  });

  it("previous within three seconds goes to the prior track", () => {
    const s = previous(seek(replaceQueue(EMPTY_STATE, [e("a"), e("b")], 1), 2));
    expect(current(s)!.workId).toBe("a");
  });

  // Every other transition keeps `current(s) !== null` and `status === "playing"` in step with
  // each other. Without a guard here, pressing previous on an empty player claims to be
  // playing index 0 of a queue with nothing in it -- a state the sink and the UI both have to
  // special-case forever afterwards.
  it("previous on an empty player stays stopped rather than inventing a track", () => {
    const s = previous(EMPTY_STATE);
    expect(s).toMatchObject({ status: "stopped", index: -1 });
    expect(current(s)).toBeNull();
  });

  it("trackEnded advances, and stops at the end of the queue", () => {
    let s = replaceQueue(EMPTY_STATE, [e("a"), e("b")]);
    s = trackEnded(s);
    expect(current(s)!.workId).toBe("b");
    s = trackEnded(s);
    expect(s.status).toBe("stopped");
  });

  it("seek clamps to the track duration and to zero", () => {
    const s = replaceQueue(EMPTY_STATE, [e("a")]);
    expect(seek(s, -5).positionS).toBe(0);
    expect(seek(s, 9999).positionS).toBe(200);
  });

  it("stop clears position but keeps the queue for resuming later", () => {
    const s = stop(seek(replaceQueue(EMPTY_STATE, [e("a")]), 50));
    expect(s).toMatchObject({ status: "stopped", positionS: 0 });
    expect(s.queue).toHaveLength(1);
  });

  it("reportPosition clamps a track to its duration", () => {
    const s = replaceQueue(EMPTY_STATE, [e("a")]);
    expect(reportPosition(s, 9999).positionS).toBe(200);
    expect(reportPosition(s, -5).positionS).toBe(0);
  });

  describe("live streams", () => {
    it("isLive distinguishes a station from a track", () => {
      expect(isLive(replaceQueue(EMPTY_STATE, [live("r")]))).toBe(true);
      expect(isLive(replaceQueue(EMPTY_STATE, [e("a")]))).toBe(false);
      expect(isLive(EMPTY_STATE)).toBe(false);
    });

    // Clamping against a null duration would floor the position at zero, so the bug this
    // guards against is not "seek does the wrong thing" but "every position report is lost".
    it("refuses a seek rather than clamping to a duration it has not got", () => {
      const s = replaceQueue(EMPTY_STATE, [live("r")]);
      expect(seek(s, 60)).toBe(s);
      expect(seek(s, 0)).toBe(s);
    });

    it("still accepts reported position, with no ceiling to clamp to", () => {
      const s = replaceQueue(EMPTY_STATE, [live("r")]);
      expect(reportPosition(s, 3600).positionS).toBe(3600);
      expect(reportPosition(s, -5).positionS).toBe(0);
    });

    // A dropped connection is not the end of anything. Advancing here would walk through a
    // queue the listener did not build, every time the network hiccuped.
    it("does not advance when the stream stops producing samples", () => {
      const s = replaceQueue(EMPTY_STATE, [live("r"), e("a")]);
      expect(trackEnded(s)).toBe(s);
      expect(current(trackEnded(s))!.workId).toBe("r");
    });

    it("still advances when the listener asks for next", () => {
      const s = next(replaceQueue(EMPTY_STATE, [live("r"), e("a")]));
      expect(current(s)!.workId).toBe("a");
    });

    it("previous goes back rather than restarting, however long it has been on", () => {
      const s = replaceQueue(EMPTY_STATE, [e("a"), live("r")], 1);
      const playedForAnHour = reportPosition(s, 3600);
      expect(current(previous(playedForAnHour))!.workId).toBe("a");
    });

    it("a track still restarts when previous comes late", () => {
      const s = reportPosition(replaceQueue(EMPTY_STATE, [e("a"), e("b")], 1), 10);
      expect(current(previous(s))!.workId).toBe("b");
      expect(previous(s).positionS).toBe(0);
    });
  });

  describe("moveAt", () => {
    const four = () => replaceQueue(EMPTY_STATE, [e("a"), e("b"), e("c"), e("d")]);
    const ids = (s: ReturnType<typeof four>) => s.queue.map((x) => x.workId);

    it("moves an upcoming entry later, current unchanged", () => {
      const r = moveAt(four(), 1, 3);
      expect(ids(r)).toEqual(["a", "c", "d", "b"]);
      expect(current(r)!.workId).toBe("a");
    });

    it("moves an upcoming entry earlier", () => {
      expect(ids(moveAt(four(), 3, 1))).toEqual(["a", "d", "b", "c"]);
    });

    it("refuses to move the current entry", () => {
      const s = four();
      expect(moveAt(s, 0, 2)).toBe(s);
    });

    it("refuses to move an entry that has already played", () => {
      const s = { ...four(), index: 2 };
      expect(moveAt(s, 1, 3)).toBe(s);
    });

    it("clamps the target into the upcoming range, never above the current track", () => {
      const s = { ...four(), index: 1 };
      const r = moveAt(s, 3, 0);
      expect(ids(r)).toEqual(["a", "b", "d", "c"]);
      expect(current(r)!.workId).toBe("b");
    });

    it("refuses a from position outside the queue", () => {
      const s = four();
      expect(moveAt(s, 9, 1)).toBe(s);
    });

    it("treats a move to the same place as a refusal", () => {
      const s = four();
      expect(moveAt(s, 2, 2)).toBe(s);
    });
  });

  it("never mutates the state it is given", () => {
    const s = replaceQueue(EMPTY_STATE, [e("a"), e("b")]);
    const before = JSON.stringify(s);
    next(s); pause(s); seek(s, 10); queueLast(s, [e("c")]);
    expect(JSON.stringify(s)).toBe(before);
  });
});

describe("shuffle and repeat", () => {
  const ids = (s: { queue: QueueEntry[] }) => s.queue.map((q) => q.workId);
  // a "random" that always picks the last candidate: Fisher-Yates then reverses
  const last = () => 0.999;

  it("shuffles only what is still to come, the playing song and those played stay put", () => {
    const s = { ...replaceQueue(EMPTY_STATE, ["a", "b", "c", "d", "e"].map(e), 1) };
    const sh = shuffleUpcoming(s, () => 0);
    expect(ids(sh).slice(0, 2)).toEqual(["a", "b"]);
    expect(ids(sh).slice(2).sort()).toEqual(["c", "d", "e"]);
    expect(ids(sh).slice(2)).not.toEqual(["c", "d", "e"]);
    expect(sh.index).toBe(1);
    expect(shuffleUpcoming(s, last)).toBeDefined();
  });

  it("unshuffling puts what is to come back in its first order, new arrivals after", () => {
    const original = ["a", "b", "c", "d", "e"].map(e);
    let s = replaceQueue(EMPTY_STATE, original, 0);
    s = shuffleUpcoming(s, () => 0);
    s = next(s); // a song on, in shuffled order
    const playing = current(s)!.workId;
    s = queueLast(s, [e("z")]);
    const back = unshuffle(s, original);
    expect(current(back)!.workId).toBe(playing);
    const after = ids(back).slice(back.index + 1);
    const want = original.map((x) => x.workId).filter((id) => after.includes(id));
    expect(after.slice(0, want.length)).toEqual(want);
    expect(after.at(-1)).toBe("z");
    expect(back.queue).toHaveLength(6);
  });

  it("repeat all goes round again; off stops at the end", () => {
    const s = replaceQueue(EMPTY_STATE, ["a", "b"].map(e), 1);
    expect(next(s)).toMatchObject({ status: "stopped" });
    expect(next(s, "all")).toMatchObject({ status: "playing", index: 0, positionS: 0 });
    expect(trackEnded(s, "all")).toMatchObject({ status: "playing", index: 0 });
  });

  it("repeat one plays the song again when it ends, but a skip still moves on", () => {
    const s = { ...replaceQueue(EMPTY_STATE, ["a", "b"].map(e), 0), positionS: 199 };
    expect(trackEnded(s, "one")).toMatchObject({ status: "playing", index: 0, positionS: 0 });
    expect(next(s, "one")).toMatchObject({ index: 1 });
  });

  it("says what plays after this one when it ends", () => {
    const s = replaceQueue(EMPTY_STATE, ["a", "b"].map(e), 1);
    expect(afterThis(s, "off")).toBeNull();
    expect(afterThis(s, "all")).toBe(0);
    expect(afterThis(s, "one")).toBe(1);
    expect(afterThis(replaceQueue(EMPTY_STATE, ["a", "b"].map(e), 0), "off")).toBe(1);
  });
});
