/**
 * Where a Sonos is in the song, to the frame, from the player's state. The Sonos says where it is
 * in whole seconds, every two (player/routing.ts), and plays what it is sent itself -- so the
 * meters for a Sonos are worked out from the file (meter/timeline.ts) and shown at this clock's
 * position.
 *
 * The guess runs on in real time while playing and is kept inside the second last reported: a
 * report of 12 means somewhere in [12, 13), so a guess outside it is pulled to the nearest edge.
 * That also follows a seek or a skip, which land far outside, and over a few reports it learns
 * where the Sonos's seconds turn.
 */
export interface ClockState { status: string; workId: string | null; positionS: number }

export function createPositionClock(now: () => number = Date.now) {
  let workId: string | null = null;
  let playing = false;
  let anchorS = 0;
  let anchorAt = 0;

  const guess = (): number => (playing ? anchorS + (now() - anchorAt) / 1000 : anchorS);
  const setAt = (s: number): void => { anchorS = s; anchorAt = now(); };

  return {
    update(s: ClockState): void {
      if (s.workId === null || s.status === "stopped") { workId = null; playing = false; return; }
      if (s.workId !== workId) {
        workId = s.workId;
        setAt(s.positionS);
      } else {
        const g = guess();
        const lo = Math.floor(s.positionS);
        setAt(g < lo ? s.positionS : g >= lo + 1 ? lo + 0.999 : g);
      }
      playing = s.status === "playing";
    },
    /** Seconds into the song, or null when nothing is playing or paused. */
    positionS(): number | null {
      return workId === null ? null : guess();
    },
    playing: (): boolean => workId !== null && playing,
    workId: (): string | null => workId,
  };
}
