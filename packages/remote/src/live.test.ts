import { describe, expect, it } from "vitest";
import {
  BACKOFF_CAP_MS, confirmsUnpaired, displayPosition, isPlayerState, nextBackoff, parseServerMessage,
} from "./live.js";

const track = { workId: "w", title: "t", artist: "a", album: "b", durationS: 100, streamPath: "/s" };

describe("reconnect backoff", () => {
  it("starts at a second and doubles to a 15s cap", () => {
    const seq: number[] = []; let b: number | null = null;
    for (let i = 0; i < 6; i++) { b = nextBackoff(b); seq.push(b); }
    expect(seq).toEqual([1000, 2000, 4000, 8000, BACKOFF_CAP_MS, BACKOFF_CAP_MS]);
  });
});

describe("the seek bar between broadcasts", () => {
  it("advances with the clock while playing", () => {
    expect(displayPosition({ status: "playing", positionS: 10, current: track }, 1000, 3500)).toBe(12.5);
  });
  it("stands still when paused", () => {
    expect(displayPosition({ status: "paused", positionS: 10, current: track }, 1000, 9000)).toBe(10);
  });
  it("never runs past the end of the track", () => {
    expect(displayPosition({ status: "playing", positionS: 99, current: track }, 0, 60_000)).toBe(100);
  });
  it("keeps counting on a live stream, which has no end", () => {
    const live = { ...track, durationS: null };
    expect(displayPosition({ status: "playing", positionS: 0, current: live }, 0, 5000)).toBe(5);
  });
});

describe("an ambiguous 4401 close", () => {
  it("only a confirmed 401 on the probe means the token was actually revoked", () => {
    expect(confirmsUnpaired(401)).toBe(true);
  });
  it("a successful probe means the close was the auth-timeout race, not a revoke", () => {
    expect(confirmsUnpaired(200)).toBe(false);
  });
  it("a probe that couldn't complete at all is not a revoke either", () => {
    expect(confirmsUnpaired(null)).toBe(false);
  });
  it("any other status (server trouble) is not a revoke", () => {
    expect(confirmsUnpaired(500)).toBe(false);
  });
});

describe("server messages", () => {
  it("takes the state out of a state message", () => {
    const s = parseServerMessage(JSON.stringify({ type: "state", state: { status: "stopped", queue: [] } }));
    expect(s).toEqual({ status: "stopped", queue: [] });
  });
  it("ignores anything else", () => {
    expect(parseServerMessage("not json")).toBeNull();
    expect(parseServerMessage(JSON.stringify({ type: "sink" }))).toBeNull();
  });
  it("recognises a player state", () => {
    expect(isPlayerState({ status: "playing", queue: [] })).toBe(true);
    expect(isPlayerState({ ok: true })).toBe(false);
  });
});
