import { randomBytes } from "node:crypto";

/**
 * Short-lived permission for a speaker that cannot authenticate.
 *
 * A Sonos is a pull player: it fetches audio from us over the LAN, and it will never present a
 * pairing token or a cookie. So the endpoint serving it has to be reachable unauthenticated,
 * and the only real question is how narrow and how guessable it is (P8/P10, decided 2026-09-04).
 *
 * The answer is a **playback session**: while the player is playing to such a destination it
 * holds one unguessable token, that token authorises **only the tracks in its own queue**, and it
 * dies when playback stops or the destination changes.
 *
 * Two properties are load-bearing and easy to lose:
 *
 * 1. **Scoped to the queue, not the catalogue.** If a token merely proved "a session exists",
 *    whoever held it could walk the whole library. Scoped this way, the worst an eavesdropper on
 *    the wifi can fetch is what is being played to that speaker — which they can already hear.
 * 2. **Server-side state, not a signed URL.** A signed token cannot be revoked before it expires,
 *    and revoking the moment the session ends is the entire point. Random bytes in a map can be
 *    deleted; an HMAC cannot. It is also simpler: no signing key, no key derivation.
 *
 * The idle timeout is a **backstop, not the mechanism**. A Sonos holds no persistent connection —
 * it fetches a track, plays it, comes back later — so there is no socket whose closing means
 * "disconnected". The session's real end is the player telling us. The timeout only exists for
 * when that never happens: the wall crashes, or the speaker silently vanishes, and without it
 * "expires on disconnect" would quietly mean "never expires".
 */

/** Generous on purpose: the explicit close is the mechanism, this only catches the missed ones. */
const DEFAULT_MAX_IDLE_MS = 2 * 60 * 60 * 1000;

export interface MediaSessions {
  /**
   * Begin a session for exactly these work ids, replacing any current one. Returns the token.
   * Replacing rather than accumulating is deliberate: one destination at a time (P10), so a
   * second session would only ever be a leak of the first.
   */
  open(workIds: readonly string[]): string;
  /** Whether this token may serve this work id. Touches the session so it stays alive. */
  allows(token: string, workId: string): boolean;
  /** End the session. Called when playback stops, the destination changes, or the queue is replaced. */
  close(): void;
  /** The current token, or null. */
  current(): string | null;
  /** Drop the session if it has gone untouched for too long. Safe to call often. */
  sweep(): void;
}

export function createMediaSessions(opts: {
  maxIdleMs?: number;
  now?: () => number;
} = {}): MediaSessions {
  const maxIdleMs = opts.maxIdleMs ?? DEFAULT_MAX_IDLE_MS;
  const now = opts.now ?? Date.now;

  let session: { token: string; allowed: Set<string>; lastUsedAt: number } | null = null;

  const expired = (): boolean => session !== null && now() - session.lastUsedAt > maxIdleMs;

  return {
    open(workIds) {
      // 32 bytes: not guessable, and short enough to sit in a URL path without comment.
      const token = randomBytes(32).toString("base64url");
      session = { token, allowed: new Set(workIds), lastUsedAt: now() };
      return token;
    },

    allows(token, workId) {
      if (session === null) return false;
      if (expired()) { session = null; return false; }
      // Compared as plain strings: the token is 256 bits of randomness, so there is no useful
      // timing signal to leak, and this is on the hot path of every audio request.
      if (token !== session.token) return false;
      if (!session.allowed.has(workId)) return false;
      session.lastUsedAt = now();
      return true;
    },

    close() { session = null; },

    current() {
      if (expired()) session = null;
      return session?.token ?? null;
    },

    sweep() { if (expired()) session = null; },
  };
}
