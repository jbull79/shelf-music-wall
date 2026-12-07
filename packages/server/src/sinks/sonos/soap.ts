import { buildDidl, upnpDuration, xml, type DidlTrack } from "./didl.js";

/**
 * The bit of UPnP a Sonos actually needs. Deliberately hand-rolled and tiny.
 *
 * Sonos speaks ordinary UPnP AV over HTTP on port 1400. Two services matter: AVTransport for
 * what is playing, RenderingControl for volume. A library would bring device discovery, groups,
 * queues, favourites and a dependency tree; we want four verbs.
 */

const AV_TRANSPORT = {
  service: "urn:schemas-upnp-org:service:AVTransport:1",
  path: "/MediaRenderer/AVTransport/Control",
} as const;

const RENDERING = {
  service: "urn:schemas-upnp-org:service:RenderingControl:1",
  path: "/MediaRenderer/RenderingControl/Control",
} as const;

export const SONOS_PORT = 1400;

/** Pull the text of the first `<tag>` — enough for the handful of scalars we read back. */
export function tagText(document: string, tag: string): string | null {
  const at = document.indexOf(`<${tag}>`);
  if (at === -1) return null;
  const from = at + tag.length + 2;
  const to = document.indexOf("<", from);
  return to === -1 ? null : document.slice(from, to);
}

export class SonosError extends Error {
  constructor(message: string, readonly upnpCode: string | null) {
    super(message);
    this.name = "SonosError";
  }
}

async function call(
  host: string,
  target: { service: string; path: string },
  action: string,
  args: Record<string, string>,
  fetchImpl: typeof fetch,
): Promise<string> {
  const inner = Object.entries(args)
    .map(([k, v]) => `<${k}>${xml(v)}</${k}>`)
    .join("");
  const envelope =
    '<?xml version="1.0"?>'
    + '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"'
    + ' s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>'
    + `<u:${action} xmlns:u="${target.service}">${inner}</u:${action}>`
    + "</s:Body></s:Envelope>";

  const res = await fetchImpl(`http://${host}:${SONOS_PORT}${target.path}`, {
    method: "POST",
    headers: {
      "content-type": 'text/xml; charset="utf-8"',
      soapaction: `"${target.service}#${action}"`,
    },
    body: envelope,
  });

  const text = await res.text();
  if (!res.ok) {
    // A UPnP fault is an HTTP 500 whose body carries the real reason. 714 ("Illegal MIME-type")
    // is the one to recognise: it means the DIDL did not declare a type the speaker accepts.
    const code = tagText(text, "errorCode");
    throw new SonosError(
      `Sonos refused ${action}${code ? ` (UPnP ${code})` : ""}`,
      code,
    );
  }
  return text;
}

export interface SonosTransport {
  /** PLAYING, PAUSED_PLAYBACK, STOPPED, TRANSITIONING… */
  state: string;
  /** Seconds into the track, or null when the speaker does not say. */
  positionS: number | null;
}

/** `H:MM:SS` back to seconds. Sonos returns `NOT_IMPLEMENTED` for a live stream. */
export function parseUpnpDuration(value: string | null): number | null {
  if (!value) return null;
  const parts = value.split(":").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  return parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
}

export function createSonosClient(host: string, fetchImpl: typeof fetch = fetch) {
  return {
    host,

    /**
     * Point the speaker at a track and hand it the metadata it cannot do without.
     *
     * The metadata is escaped going in — it is XML inside an XML element — which `call` does.
     */
    async setTrack(track: DidlTrack): Promise<void> {
      await call(host, AV_TRANSPORT, "SetAVTransportURI", {
        InstanceID: "0",
        CurrentURI: track.url,
        CurrentURIMetaData: buildDidl(track),
      }, fetchImpl);
    },

    async play(): Promise<void> {
      await call(host, AV_TRANSPORT, "Play", { InstanceID: "0", Speed: "1" }, fetchImpl);
    },
    async pause(): Promise<void> {
      await call(host, AV_TRANSPORT, "Pause", { InstanceID: "0" }, fetchImpl);
    },
    async stop(): Promise<void> {
      await call(host, AV_TRANSPORT, "Stop", { InstanceID: "0" }, fetchImpl);
    },
    async seek(positionS: number): Promise<void> {
      await call(host, AV_TRANSPORT, "Seek", {
        InstanceID: "0", Unit: "REL_TIME", Target: upnpDuration(positionS),
      }, fetchImpl);
    },

    /** What the speaker believes it is doing. The player is authoritative, but it is not the
     *  one decoding, so this is how the truth gets back. */
    async transport(): Promise<SonosTransport> {
      const info = await call(host, AV_TRANSPORT, "GetTransportInfo", { InstanceID: "0" }, fetchImpl);
      const position = await call(host, AV_TRANSPORT, "GetPositionInfo", { InstanceID: "0" }, fetchImpl);
      return {
        state: tagText(info, "CurrentTransportState") ?? "UNKNOWN",
        positionS: parseUpnpDuration(tagText(position, "RelTime")),
      };
    },

    /** Volume is 0..100 on the wire; Shelf works in 0..1 everywhere else. */
    async setVolume(level: number): Promise<void> {
      const percent = Math.round(Math.min(1, Math.max(0, level)) * 100);
      await call(host, RENDERING, "SetVolume", {
        InstanceID: "0", Channel: "Master", DesiredVolume: String(percent),
      }, fetchImpl);
    },

    /**
     * The speaker's own sound settings (Settings -> Sonos, the owner 2026-10-28). Night sound and speech
     * enhancement exist only on a soundbar; anything else refuses GetEQ, read here as null.
     */
    async sound(): Promise<SonosSound> {
      const read = async (target: { service: string; path: string }, action: string, tag: string, args: Record<string, string> = {}) =>
        tagText(await call(host, target, action, { InstanceID: "0", ...args }, fetchImpl), tag);
      const eq = async (type: string): Promise<boolean | null> => {
        try { return (await read(RENDERING, "GetEQ", "CurrentValue", { EQType: type })) === "1"; } catch { return null; }
      };
      return {
        bass: Number(await read(RENDERING, "GetBass", "CurrentBass")),
        treble: Number(await read(RENDERING, "GetTreble", "CurrentTreble")),
        loudness: (await read(RENDERING, "GetLoudness", "CurrentLoudness", { Channel: "Master" })) === "1",
        crossfade: (await read(AV_TRANSPORT, "GetCrossfadeMode", "CrossfadeMode")) === "1",
        nightMode: await eq("NightMode"),
        speech: await eq("DialogLevel"),
      };
    },

    /** Sets what `change` holds and nothing else; bass and treble are kept to the speaker's -10..10. */
    async setSound(change: Partial<SonosSound>): Promise<void> {
      const set = (target: { service: string; path: string }, action: string, args: Record<string, string>) =>
        call(host, target, action, { InstanceID: "0", ...args }, fetchImpl);
      const level = (n: number) => String(Math.round(Math.min(10, Math.max(-10, n))));
      const flag = (b: boolean) => (b ? "1" : "0");
      if (change.bass !== undefined) await set(RENDERING, "SetBass", { DesiredBass: level(change.bass) });
      if (change.treble !== undefined) await set(RENDERING, "SetTreble", { DesiredTreble: level(change.treble) });
      if (change.loudness !== undefined) await set(RENDERING, "SetLoudness", { Channel: "Master", DesiredLoudness: flag(change.loudness) });
      if (change.crossfade !== undefined) await set(AV_TRANSPORT, "SetCrossfadeMode", { CrossfadeMode: flag(change.crossfade) });
      if (typeof change.nightMode === "boolean") await set(RENDERING, "SetEQ", { EQType: "NightMode", DesiredValue: flag(change.nightMode) });
      if (typeof change.speech === "boolean") await set(RENDERING, "SetEQ", { EQType: "DialogLevel", DesiredValue: flag(change.speech) });
    },
  };
}

/** A speaker's sound settings; nightMode and speech are null where the speaker has none. */
export interface SonosSound {
  bass: number;
  treble: number;
  loudness: boolean;
  crossfade: boolean;
  nightMode: boolean | null;
  speech: boolean | null;
}

export type SonosClient = ReturnType<typeof createSonosClient>;
