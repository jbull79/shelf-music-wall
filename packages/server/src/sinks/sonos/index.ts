import type { MediaSessions } from "../../player/mediaSessions.js";
import type { Sink, SinkCommand, SinkTrack } from "../types.js";
import { createSonosClient, type SonosClient } from "./soap.js";

/**
 * Playing to a Sonos.
 *
 * Unlike a local output, nothing streams *through* here: the speaker is handed a URL and
 * fetches it itself. That single fact shapes everything below — the URL has to be absolute and
 * reachable from the speaker, it has to carry permission the speaker cannot supply, and the
 * speaker's own idea of what it is doing has to be read back rather than assumed.
 */

/** What the speaker is told when we cannot work out what we are serving. */
const FALLBACK_MIME = "audio/mpeg";

export interface SonosSinkOptions {
  host: string;
  /** How the speaker addresses this server: `http://192.168.1.218:8080`. Not localhost. */
  mediaBaseUrl: string;
  sessions: MediaSessions;
  /** Where to look up what we are actually serving. Local, so it costs nothing. */
  localBaseUrl?: string;
  fetchImpl?: typeof fetch;
  /** A name for the destination list; the room, normally. */
  name?: string;
  onError?: (message: string) => void;
  /** The speaker refused a load (a SOAP fault, or it could not be reached): nothing will play. */
  onLoadFailed?: () => void;
}

/**
 * What the speaker should fetch, and the permission to fetch it.
 *
 * A station already lives somewhere else and the speaker can reach it directly — proxying it
 * through us would only add a hop and lose nothing but bandwidth. A library track is ours, so it
 * gets a session URL.
 *
 * The session holds **one track**, not the whole queue. The plan allowed for the queue; one track
 * is strictly narrower and no harder, because we drive the speaker a URI at a time rather than
 * handing it our queue — so it never needs permission for a track it has not been sent to.
 */
function urlFor(
  track: SinkTrack, streamUrl: string | undefined, base: string, sessions: MediaSessions,
): string {
  // Revoke first, whatever happens next. Whatever the last track needed permission for, it does
  // not need it now -- and the station branch below returns without opening anything, so without
  // this an external stream would leave the previous track's token alive for its whole idle
  // window. `open` replaces a session anyway; this is here so no early return can skip it.
  sessions.close();
  // A station the speaker fetches itself: a manifest is handed straight through as the absolute
  // URL the directory gave. A station we proxy (a relative path to our ICY proxy) falls through to
  // a session URL like a track: the proxy lives on the loopback-only kiosk, and /media -- on the
  // companion, the LAN surface -- serves a `station:<id>` work id through it (P8 Phase 2).
  if (track.live && streamUrl && /^https?:\/\//i.test(streamUrl)) return streamUrl;
  const token = sessions.open([track.workId]);
  return `${base.replace(/\/$/, "")}/media/${token}/${encodeURIComponent(track.workId)}`;
}

/** Where to ask, locally, what a source's content-type is -- see `mimeOf`. */
function mimeProbeUrl(track: SinkTrack, streamUrl: string | undefined, localBase: string): string {
  // Anything the shelf serves itself on another route -- a proxied station, a podcast episode --
  // is probed there. The library stream path only serves catalogue work ids.
  if (streamUrl && !/^https?:\/\//i.test(streamUrl)) {
    return `${localBase}${streamUrl.startsWith("/") ? "" : "/"}${streamUrl}`;
  }
  // A manifest station the speaker fetches itself: ask the origin.
  if (track.live && streamUrl) return streamUrl;
  return `${localBase}/api/stream/${encodeURIComponent(track.workId)}`;
}

export function createSonosSink(opts: SonosSinkOptions): Sink {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const client: SonosClient = createSonosClient(opts.host, fetchImpl);
  const report = opts.onError ?? ((m: string) => console.error(m));
  const localBase = (opts.localBaseUrl ?? "http://127.0.0.1:8080").replace(/\/$/, "");

  /**
   * What we are about to serve, asked of ourselves.
   *
   * The type cannot be guessed from the URL — our stream path has no extension, which is the
   * very thing that makes Sonos refuse without metadata — and it cannot be hardcoded either,
   * because the library is mixed. One local HEAD is the honest answer.
   */
  async function mimeOf(url: string): Promise<string> {
    try {
      const res = await fetchImpl(url, { method: "HEAD", signal: AbortSignal.timeout(3000) });
      return res.headers.get("content-type")?.split(";")[0]?.trim() || FALLBACK_MIME;
    } catch {
      return FALLBACK_MIME;
    }
  }

  /** Commands arrive synchronously and the speaker is over a network, so they are run in order. */
  let chain: Promise<unknown> = Promise.resolve();
  const run = (what: string, fn: () => Promise<unknown>): void => {
    chain = chain
      .then(fn)
      .catch((e: unknown) => report(`sonos ${what}: ${e instanceof Error ? e.message : String(e)}`));
  };

  return {
    name: opts.name ?? `sonos:${opts.host}`,
    kind: "sonos",

    send(cmd: SinkCommand): void {
      switch (cmd.type) {
        case "load": {
          const track = cmd.track;
          if (!track) return; // a load with nothing to describe cannot be sent to a Sonos
          run("load", async () => {
            const url = urlFor(track, cmd.streamUrl, opts.mediaBaseUrl, opts.sessions);
            try {
              await client.setTrack({
                title: track.title, artist: track.artist, album: track.album,
                durationS: track.durationS, url,
                mimeType: await mimeOf(mimeProbeUrl(track, cmd.streamUrl, localBase)),
              });
              await client.play();
            } catch (e) {
              opts.onLoadFailed?.();
              throw e;
            }
            // The player follows a load with a pause when it is not playing, so starting here
            // and being stopped a moment later is correct and inaudible.
            if (cmd.positionS && cmd.positionS > 0 && !track.live) await client.seek(cmd.positionS);
          });
          return;
        }
        case "pause": run("pause", () => client.pause()); return;
        case "resume": run("resume", () => client.play()); return;
        case "seek":
          if (typeof cmd.positionS === "number") run("seek", () => client.seek(cmd.positionS!));
          return;
        case "stop":
          run("stop", async () => {
            // `finally`, not after: revoking is a local delete that cannot fail, and a speaker
            // that has gone away is exactly when stop throws -- and exactly when leaving the
            // token live would matter most.
            try {
              await client.stop();
            } finally {
              opts.sessions.close();
            }
          });
          return;
      }
    },

    setVolume(level: number): void {
      run("volume", () => client.setVolume(level));
    },

    async close(): Promise<void> {
      run("close", async () => {
        try {
          await client.stop();
        } finally {
          opts.sessions.close();
        }
      });
      await chain;
    },
  };
}

/** What the speaker believes, for the player to reconcile against. */
export async function sonosTransport(
  host: string, fetchImpl: typeof fetch = fetch,
): Promise<{ state: string; positionS: number | null }> {
  return createSonosClient(host, fetchImpl).transport();
}
