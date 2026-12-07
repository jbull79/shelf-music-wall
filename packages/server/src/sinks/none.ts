import type { Sink } from "./types.js";

/**
 * "This screen" on a machine with no sound output (the Mac stack, a Pi without a card): every
 * command goes nowhere. Its kind makes the player state say `audioOutput: "none"`, so the wall
 * and the phone say there is no sound rather than show "playing" to a silent room.
 */
export function createNoOutputSink(): Sink {
  return { name: "This screen", kind: "none", send() {} };
}
