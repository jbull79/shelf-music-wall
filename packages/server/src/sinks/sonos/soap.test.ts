import { describe, expect, it, vi } from "vitest";
import { createSonosClient, parseUpnpDuration, SonosError, tagText } from "./soap.js";

const ok = (body = "<ok/>") =>
  vi.fn(async () => new Response(body, { status: 200 }));

const fault = (code: string) =>
  vi.fn(async () => new Response(
    `<s:Envelope><s:Body><s:Fault><detail><UPnPError>`
    + `<errorCode>${code}</errorCode></UPnPError></detail></s:Fault></s:Body></s:Envelope>`,
    { status: 500 },
  ));

const track = {
  title: "Nude", artist: "Radiohead", album: "In Rainbows",
  durationS: 254, url: "http://pi:8080/api/stream/x", mimeType: "audio/mpeg",
};

describe("helpers", () => {
  it("reads a tag", () => {
    expect(tagText("<a><CurrentTransportState>PLAYING</CurrentTransportState></a>",
      "CurrentTransportState")).toBe("PLAYING");
    expect(tagText("<a/>", "Missing")).toBeNull();
  });

  it("parses H:MM:SS, and refuses what Sonos sends for a live stream", () => {
    expect(parseUpnpDuration("0:04:14")).toBe(254);
    expect(parseUpnpDuration("1:01:11")).toBe(3671);
    expect(parseUpnpDuration("NOT_IMPLEMENTED")).toBeNull();
    expect(parseUpnpDuration(null)).toBeNull();
  });
});

describe("sonos client", () => {
  it("sends the DIDL metadata with the URI, escaped as a nested document", async () => {
    const f = ok();
    await createSonosClient("192.168.1.33", f).setTrack(track);

    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe("http://192.168.1.33:1400/MediaRenderer/AVTransport/Control");
    expect((init!.headers as Record<string, string>).soapaction)
      .toBe('"urn:schemas-upnp-org:service:AVTransport:1#SetAVTransportURI"');

    const body = init!.body as string;
    // The metadata must be present -- its absence is the 714 that stopped the first spike.
    expect(body).toContain("<CurrentURIMetaData>");
    // ...and escaped, because it is XML inside an XML element.
    expect(body).toContain("&lt;DIDL-Lite");
    expect(body).toContain("http-get:*:audio/mpeg:*".replace(/:/g, ":")); // survives escaping
    expect(body).not.toContain("<DIDL-Lite"); // never raw
  });

  it("turns a UPnP fault into an error carrying the code", async () => {
    const client = createSonosClient("host", fault("714"));
    await expect(client.setTrack(track)).rejects.toMatchObject({
      name: "SonosError", upnpCode: "714",
    });
    await expect(client.setTrack(track)).rejects.toThrow(/714/);
  });

  it("reads transport state and position back", async () => {
    const f = vi.fn(async (_u: string, init?: RequestInit) => {
      const action = (init!.headers as Record<string, string>).soapaction;
      if (action.includes("GetTransportInfo")) {
        return new Response("<CurrentTransportState>PLAYING</CurrentTransportState>", { status: 200 });
      }
      return new Response("<RelTime>0:00:06</RelTime>", { status: 200 });
    });
    const t = await createSonosClient("host", f as unknown as typeof fetch).transport();
    expect(t).toEqual({ state: "PLAYING", positionS: 6 });
  });

  it("converts volume from 0..1 to the 0..100 the wire wants, and clamps", async () => {
    const f = ok();
    const c = createSonosClient("host", f);
    await c.setVolume(0.42);
    expect(f.mock.calls[0]![1]!.body as string).toContain("<DesiredVolume>42</DesiredVolume>");
    await c.setVolume(9);
    expect(f.mock.calls[1]![1]!.body as string).toContain("<DesiredVolume>100</DesiredVolume>");
    await c.setVolume(-1);
    expect(f.mock.calls[2]![1]!.body as string).toContain("<DesiredVolume>0</DesiredVolume>");
  });

  it("seeks in the H:MM:SS the spec demands", async () => {
    const f = ok();
    await createSonosClient("host", f).seek(3671);
    expect(f.mock.calls[0]![1]!.body as string).toContain("<Target>1:01:11</Target>");
  });
});

describe("SonosError", () => {
  it("keeps the code for callers that care which failure it was", () => {
    expect(new SonosError("x", "701").upnpCode).toBe("701");
  });
});

/** A speaker that answers each action from `answers` (by action name), or with a UPnP fault. */
function speaker(answers: Record<string, string>) {
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const action = String((init!.headers as Record<string, string>).soapaction).split("#")[1]!.replace('"', "");
    const body = answers[action];
    if (body === undefined) {
      return new Response("<s:Fault><UPnPError><errorCode>401</errorCode></UPnPError></s:Fault>", { status: 500 });
    }
    return new Response(`<s:Envelope><s:Body>${body}</s:Body></s:Envelope>`, { status: 200 });
  });
}

describe("a speaker's sound (the owner, 2026-10-28)", () => {
  it("reads bass, treble, loudness and crossfade; a speaker with no night or speech setting says so", async () => {
    const f = speaker({
      GetBass: "<CurrentBass>4</CurrentBass>", GetTreble: "<CurrentTreble>-2</CurrentTreble>",
      GetLoudness: "<CurrentLoudness>1</CurrentLoudness>", GetCrossfadeMode: "<CrossfadeMode>0</CrossfadeMode>",
    });
    expect(await createSonosClient("h", f).sound()).toEqual({
      bass: 4, treble: -2, loudness: true, crossfade: false, nightMode: null, speech: null,
    });
  });

  it("reads a soundbar's night sound and speech enhancement", async () => {
    const f = speaker({
      GetBass: "<CurrentBass>0</CurrentBass>", GetTreble: "<CurrentTreble>0</CurrentTreble>",
      GetLoudness: "<CurrentLoudness>0</CurrentLoudness>", GetCrossfadeMode: "<CrossfadeMode>1</CrossfadeMode>",
      GetEQ: "<CurrentValue>1</CurrentValue>",
    });
    const s = await createSonosClient("h", f).sound();
    expect(s).toMatchObject({ crossfade: true, nightMode: true, speech: true });
    const eq = f.mock.calls.filter((c) => String((c[1]!.headers as Record<string, string>).soapaction).includes("GetEQ"));
    expect(eq.map((c) => c[1]!.body as string).join()).toMatch(/NightMode[\s\S]*DialogLevel/);
  });

  it("sets each, on the service and with the argument a Sonos expects", async () => {
    const f = ok();
    const c = createSonosClient("h", f);
    await c.setSound({ bass: 3, treble: -1, loudness: false, crossfade: true, nightMode: true, speech: false });
    const sent = f.mock.calls.map((x) => [String((x[1]!.headers as Record<string, string>).soapaction).split("#")[1]!.replace('"', ""), x[1]!.body as string]);
    expect(sent.map((s) => s[0])).toEqual(["SetBass", "SetTreble", "SetLoudness", "SetCrossfadeMode", "SetEQ", "SetEQ"]);
    expect(sent[0]![1]).toContain("<DesiredBass>3</DesiredBass>");
    expect(sent[1]![1]).toContain("<DesiredTreble>-1</DesiredTreble>");
    expect(sent[2]![1]).toMatch(/<Channel>Master<\/Channel><DesiredLoudness>0<\/DesiredLoudness>/);
    expect(sent[3]![1]).toContain("<CrossfadeMode>1</CrossfadeMode>");
    expect(sent[4]![1]).toMatch(/<EQType>NightMode<\/EQType><DesiredValue>1<\/DesiredValue>/);
    expect(sent[5]![1]).toMatch(/<EQType>DialogLevel<\/EQType><DesiredValue>0<\/DesiredValue>/);
    expect(f.mock.calls[3]![0]).toContain("/MediaRenderer/AVTransport/Control");
  });

  it("sends only what changed, and keeps bass and treble in -10..10", async () => {
    const f = ok();
    await createSonosClient("h", f).setSound({ bass: 14 });
    expect(f).toHaveBeenCalledTimes(1);
    expect(f.mock.calls[0]![1]!.body as string).toContain("<DesiredBass>10</DesiredBass>");
  });
});
