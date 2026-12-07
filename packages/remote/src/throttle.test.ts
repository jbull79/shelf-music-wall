import { describe, expect, it } from "vitest";
import { throttleLatest, type Clock } from "./throttle.js";

function fakeClock() {
  let t = 0; const timers: { at: number; fn: () => void; id: number }[] = []; let id = 0;
  const clock: Clock = {
    now: () => t,
    set: (fn, ms) => { timers.push({ at: t + ms, fn, id: ++id }); return id; },
    clear: (h) => { const i = timers.findIndex((x) => x.id === h); if (i >= 0) timers.splice(i, 1); },
  };
  const advance = (ms: number) => {
    t += ms;
    for (const due of timers.filter((x) => x.at <= t)) { timers.splice(timers.indexOf(due), 1); due.fn(); }
  };
  return { clock, advance };
}

describe("throttleLatest", () => {
  it("sends the first value at once, then at most one per interval, always the latest", () => {
    const sent: number[] = []; const { clock, advance } = fakeClock();
    const th = throttleLatest((v: number) => sent.push(v), 150, clock);
    th.push(0.1); th.push(0.2); th.push(0.3);
    expect(sent).toEqual([0.1]);
    advance(150);
    expect(sent).toEqual([0.1, 0.3]);
  });

  it("flush sends the final value immediately and cancels the pending one", () => {
    const sent: number[] = []; const { clock, advance } = fakeClock();
    const th = throttleLatest((v: number) => sent.push(v), 150, clock);
    th.push(0.1); th.push(0.2); th.flush(0.25);
    advance(500);
    expect(sent).toEqual([0.1, 0.25]);
  });
});
