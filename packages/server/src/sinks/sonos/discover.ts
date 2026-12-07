import { createSocket } from "node:dgram";
import { tagText, SONOS_PORT } from "./soap.js";

/**
 * Finding Sonos speakers on the network.
 *
 * SSDP: a UDP multicast question, and every ZonePlayer that hears it answers with a URL to its
 * own description. Proved against a Sonos One on 2026-09-04 — one M-SEARCH, one answer,
 * `roomName` "Kitchen".
 *
 * The parsing is split out from the sockets so the awkward half can be tested without a network.
 */

const SSDP_ADDRESS = "239.255.255.250";
const SSDP_PORT = 1900;
/** Sonos answers this; a generic `ssdp:all` would drag in every printer and television. */
const ZONE_PLAYER = "urn:schemas-upnp-org:device:ZonePlayer:1";

export interface SonosDevice {
  host: string;
  /** The room it is assigned to — "Kitchen" — which is the only name a person recognises. */
  room: string;
  model: string;
  /** The RINCON id. Stable across IP changes, so it is what a saved choice should remember. */
  uuid: string;
}

/** The `LOCATION` header of an SSDP reply, or null if it carried none. */
export function locationOf(response: string): string | null {
  for (const line of response.split(/\r?\n/)) {
    const at = line.indexOf(":");
    if (at !== -1 && line.slice(0, at).trim().toLowerCase() === "location") {
      return line.slice(at + 1).trim();
    }
  }
  return null;
}

/** Host from a description URL: `http://192.168.1.33:1400/xml/...` -> `192.168.1.33`. */
export function hostOf(location: string): string | null {
  try {
    return new URL(location).hostname || null;
  } catch {
    return null;
  }
}

/** Room, model and uuid out of a ZonePlayer's device description. */
export function parseDescription(xml: string): { room: string; model: string; uuid: string } | null {
  const room = tagText(xml, "roomName");
  if (room === null) return null;
  const udn = tagText(xml, "UDN") ?? "";
  return {
    room,
    model: tagText(xml, "modelName") ?? "Sonos",
    // `uuid:RINCON_...` -> `RINCON_...`
    uuid: udn.startsWith("uuid:") ? udn.slice(5) : udn,
  };
}

/**
 * Ask the network for Sonos speakers.
 *
 * Resolves after `timeoutMs` with whatever answered — discovery has no completion, only a pause
 * long enough to be fair. A speaker that is off simply does not reply, which is the correct
 * answer to "what can I play to".
 */
export async function discoverSonos(opts: {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
} = {}): Promise<SonosDevice[]> {
  const timeoutMs = opts.timeoutMs ?? 3000;
  const fetchImpl = opts.fetchImpl ?? fetch;

  const locations = await new Promise<Set<string>>((resolve) => {
    const found = new Set<string>();
    const socket = createSocket({ type: "udp4", reuseAddr: true });
    const done = (): void => {
      try { socket.close(); } catch { /* already closed */ }
      resolve(found);
    };

    socket.on("message", (buf) => {
      const location = locationOf(buf.toString());
      if (location) found.add(location);
    });
    // A discovery that cannot open a socket is an empty list, not a crash: the wall must still
    // play through the destinations it already has.
    socket.on("error", done);

    socket.bind(() => {
      const query = [
        "M-SEARCH * HTTP/1.1",
        `HOST: ${SSDP_ADDRESS}:${SSDP_PORT}`,
        'MAN: "ssdp:discover"',
        "MX: 1",
        `ST: ${ZONE_PLAYER}`,
        "", "",
      ].join("\r\n");
      socket.send(Buffer.from(query), SSDP_PORT, SSDP_ADDRESS);
      setTimeout(done, timeoutMs);
    });
  });

  const devices = new Map<string, SonosDevice>();
  await Promise.all([...locations].map(async (location) => {
    const host = hostOf(location);
    if (host === null || devices.has(host)) return;
    try {
      const res = await fetchImpl(location, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) return;
      const described = parseDescription(await res.text());
      if (described) devices.set(host, { host, ...described });
    } catch {
      // A speaker that answered SSDP but will not describe itself is not one we can drive.
    }
  }));

  return [...devices.values()].sort((a, b) => a.room.localeCompare(b.room));
}

export { SONOS_PORT };
