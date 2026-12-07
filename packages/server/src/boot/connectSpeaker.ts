import type { BtResult } from "../bluetooth/client.js";
import type { Codecs } from "../bluetooth/codecs.js";

/**
 * The speaker's PipeWire output, connecting it first if need be; null if it never came up.
 * Shared by the local sink (connect on play) and the router (connect when chosen mid-song).
 *
 * Once the output is there the speaker's wanted codec is made active -- before mpv starts on it,
 * so the switch (which recreates the output) orphans nothing. Already-connected speakers too: one
 * that switched itself on never came through here.
 */
/** 40 looks at `everyMs` (~10 s): a connect at the start, then again at ~3 s and ~6 s. */
const LOOKS = 40;
const RETRY_EVERY = 12;
const TRIES = 3;
/** Waiting out a connection already under way: ~20 s at 250 ms. */
const BUSY_LOOKS = 80;

export function createConnectSpeaker(deps: {
  bluetoothOutput: (address: string) => Promise<string | null>;
  connect: (address: string) => Promise<BtResult | null>;
  codecs?: Pick<Codecs, "apply"> | undefined;
  /** How often to look for the output (ms). */
  everyMs?: number;
}): (address: string, signal?: AbortSignal) => Promise<string | null> {
  const everyMs = deps.everyMs ?? 250;
  const ready = async (address: string, out: string): Promise<string> => {
    await deps.codecs?.apply(address);
    return out;
  };
  return async (address, signal) => {
    const now = await deps.bluetoothOutput(address);
    if (now) return ready(address, now);
    // A failed connect may only be busy: a speaker switched on reconnects to the Pi by itself, and
    // a connect at the same moment is refused "already in progress" (shelf, 2026-10-09). So
    // keep looking for the output whatever the answer, and try again a couple of times.
    // But "busy" -- a connection already under way, usually the speaker's own -- is waited for, not
    // retried: retrying collided with it every time and neither got through (shelf).
    let busy = false;
    for (let i = 0; i < (busy ? BUSY_LOOKS : LOOKS) && !signal?.aborted; i++) {
      if (!busy && i % RETRY_EVERY === 0 && i / RETRY_EVERY < TRIES) {
        const r = await deps.connect(address).catch(() => null);
        if (r && !r.ok && r.busy) busy = true;
      }
      // PipeWire takes a moment to publish a freshly connected speaker as an output.
      await new Promise((res) => setTimeout(res, everyMs));
      const out = await deps.bluetoothOutput(address);
      if (out && !signal?.aborted) return ready(address, out);
    }
    return null;
  };
}
