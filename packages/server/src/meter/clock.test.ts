import { describe, expect, it } from "vitest";
import { createPositionClock } from "./clock.js";

const at = () => {
  let t = 1_000_000;
  return { now: () => t, wait: (ms: number) => { t += ms; } };
};
const playing = (workId: string, positionS: number) => ({ status: "playing", workId, positionS });

describe("where a Sonos is in the song, between its whole-second reports", () => {
  it("knows nothing until it has heard of a song", () => {
    expect(createPositionClock().positionS()).toBeNull();
  });

  it("runs on from a report while playing", () => {
    const c = at(); const clock = createPositionClock(c.now);
    clock.update(playing("a", 10));
    c.wait(400);
    expect(clock.positionS()).toBeCloseTo(10.4);
  });

  it("stands still while paused, and runs on from there when played again", () => {
    const c = at(); const clock = createPositionClock(c.now);
    clock.update(playing("a", 10));
    c.wait(300);
    clock.update({ status: "paused", workId: "a", positionS: 10 });
    c.wait(5000);
    expect(clock.positionS()).toBeCloseTo(10.3);
    clock.update(playing("a", 10));
    c.wait(200);
    expect(clock.positionS()).toBeCloseTo(10.5);
  });

  // The Sonos says 12 for the whole of the twelfth second: a guess outside [12, 13) is wrong,
  // and pulled to the nearest edge. Over a few reports that pins down where the seconds turn.
  it("keeps its guess inside the second the Sonos reports", () => {
    const c = at(); const clock = createPositionClock(c.now);
    clock.update(playing("a", 12));
    c.wait(2000); // guess 14.0, but the Sonos still says 13: it started late
    clock.update(playing("a", 13));
    expect(clock.positionS()).toBeCloseTo(13.999, 2);
    c.wait(2000);
    clock.update(playing("a", 14)); // guess 15.999 > 15: pulled back again
    expect(clock.positionS()).toBeLessThan(15);
    expect(clock.positionS()).toBeGreaterThanOrEqual(14);
  });

  it("is pulled forward when it falls behind", () => {
    const c = at(); const clock = createPositionClock(c.now);
    clock.update(playing("a", 5));
    c.wait(1000);
    clock.update(playing("a", 8));
    expect(clock.positionS()).toBe(8);
  });

  it("leaves a guess inside the reported second alone", () => {
    const c = at(); const clock = createPositionClock(c.now);
    clock.update(playing("a", 5));
    c.wait(500);
    clock.update(playing("a", 5));
    expect(clock.positionS()).toBeCloseTo(5.5);
  });

  it("follows a seek", () => {
    const c = at(); const clock = createPositionClock(c.now);
    clock.update(playing("a", 5));
    c.wait(500);
    clock.update(playing("a", 120));
    expect(clock.positionS()).toBe(120);
  });

  it("starts again at a new song", () => {
    const c = at(); const clock = createPositionClock(c.now);
    clock.update(playing("a", 200.7));
    c.wait(100);
    clock.update(playing("b", 0));
    expect(clock.positionS()).toBe(0);
    expect(clock.workId()).toBe("b");
  });

  it("is unknown when nothing plays", () => {
    const clock = createPositionClock();
    clock.update(playing("a", 3));
    clock.update({ status: "stopped", workId: null, positionS: 0 });
    expect(clock.positionS()).toBeNull();
  });
});
