import type { PlayerState } from "./api.js";

export const BACKOFF_START_MS = 1000;
export const BACKOFF_CAP_MS = 15000;
/** The companion closes an unauthenticated or refused socket with this code. */
export const UNPAIRED_CLOSE = 4401;

export function nextBackoff(prev: number | null): number {
  return prev === null ? BACKOFF_START_MS : Math.min(BACKOFF_CAP_MS, prev * 2);
}

/**
 * Where the seek bar should be now. The server broadcasts on change, not every second, so the
 * phone moves the bar on its own clock from the last state it got and snaps to the next one.
 */
export function displayPosition(
  p: Pick<PlayerState, "status" | "positionS" | "current">, receivedAt: number, now: number,
): number {
  if (p.status !== "playing" || !p.current) return p.positionS;
  const advanced = p.positionS + (now - receivedAt) / 1000;
  const d = p.current.durationS;
  return d === null ? advanced : Math.min(d, advanced);
}

/**
 * The server closes the controller socket with 4401 both for a bad/revoked token AND for no
 * auth message within its timeout -- the same code covers a real revoke and a reconnect that
 * simply lost the race against the timer (an iOS suspend, a Wi-Fi stall). Only a fresh guarded
 * call that itself comes back 401 confirms the token was actually revoked; any other outcome --
 * success, or a probe that couldn't complete at all (network drop, no response) -- means this
 * was the timeout race, and the phone should reconnect normally rather than forget a valid token.
 */
export function confirmsUnpaired(probeStatus: number | null): boolean {
  return probeStatus === 401;
}

export function isPlayerState(v: unknown): v is PlayerState {
  return typeof v === "object" && v !== null && "status" in v && "queue" in v;
}

export function parseServerMessage(raw: string): PlayerState | null {
  try {
    const msg = JSON.parse(raw) as { type?: string; state?: unknown };
    return msg.type === "state" && isPlayerState(msg.state) ? msg.state : null;
  } catch {
    return null;
  }
}
