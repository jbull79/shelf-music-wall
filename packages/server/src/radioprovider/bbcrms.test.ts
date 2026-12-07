import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { BBC_RMS_SERVICE_IDS, bbcRmsServiceId, createBbcRms } from "./bbcrms.js";

const segments = readFileSync(new URL("./fixtures/rms-segments-latest.json", import.meta.url), "utf8");
const scheduleBody = readFileSync(new URL("./fixtures/rms-schedules-today.json", import.meta.url), "utf8");

/** A station shaped like a kept BBC station: an ip bearer whose URL embeds the service id. */
const station = (url: string, homepage: string | null = null) =>
  ({ bearers: [{ kind: "ip" as const, url }], homepage });

describe("bbcRmsServiceId — mapping a station to a BBC service id", () => {
  it("reads the id from a BBC HLS bearer URL", () => {
    // The real shelf bearer URLs.
    expect(bbcRmsServiceId(station("http://as-hls-ww-live.akamaized.net/pool_74208725/live/ww/bbc_radio_two/bbc_radio_two.isml/bbc_radio_two-audio%3d128000.norewind.m3u8")))
      .toBe("bbc_radio_two");
    expect(bbcRmsServiceId(station("http://a.files.bbci.co.uk/ms6/live/X/audio/simulcast/hls/nonuk/pc_hd_abr_v2/ak/bbc_radio_one.m3u8")))
      .toBe("bbc_radio_one");
    expect(bbcRmsServiceId(station("http://as-hls-ww-live.akamaized.net/pool_81827798/live/ww/bbc_6music/bbc_6music.isml/x.m3u8")))
      .toBe("bbc_6music");
    // Radio 4 Extra, not 4 FM -- the actual kept station.
    expect(bbcRmsServiceId(station("http://x/live/ww/bbc_radio_four_extra/bbc_radio_four_extra.isml/x.m3u8")))
      .toBe("bbc_radio_four_extra");
  });

  it("falls back to the homepage when the bearer URL has no id", () => {
    expect(bbcRmsServiceId(station("https://some.cdn/stream.m3u8", "https://www.bbc.co.uk/radio2")))
      .toBe("bbc_radio_two");
    expect(bbcRmsServiceId(station("https://some.cdn/stream.m3u8", "https://www.bbc.co.uk/6music")))
      .toBe("bbc_6music");
  });

  it("returns null for a non-BBC station, so only BBC stations are ever polled", () => {
    expect(bbcRmsServiceId(station("http://ice-the.musicradio.com/ClassicFMMP3", "http://www.classicfm.com/"))).toBeNull();
    expect(bbcRmsServiceId(station("https://radio.virginradio.co.uk/stream"))).toBeNull();
  });

  it("only ever yields an id from the known BBC services allowlist", () => {
    // A made-up bbc_ token must not be contacted.
    expect(bbcRmsServiceId(station("http://x/live/ww/bbc_pirate_nonsense/x.m3u8"))).toBeNull();
    for (const id of [...BBC_RMS_SERVICE_IDS]) expect(id.startsWith("bbc_")).toBe(true);
  });
});

describe("nowPlaying — the current track from RMS", () => {
  const rmsFetch = (body: string, status = 200) =>
    vi.fn(async () => new Response(body, { status })) as unknown as typeof fetch;

  it("takes the most recent music segment: primary is the artist, secondary the track", async () => {
    const rms = createBbcRms({ contact: "x@y.z", fetchImpl: rmsFetch(segments) });
    const np = await rms.nowPlaying("bbc_radio_two");
    // data[0] in the fixture is Backstreet Boys — Everybody (Backstreet's Back).
    expect(np).toMatchObject({ artist: "Backstreet Boys", title: "Everybody (Backstreet's Back)" });
    // The {recipe} placeholder is resolved to a concrete size on the BBC image CDN.
    expect(np!.imageUrl).toBe("https://ichef.bbci.co.uk/images/ic/320x320/p04wyqr4.jpg");
    rms.stop();
  });

  it("calls the right service endpoint with a contact user-agent", async () => {
    const f = rmsFetch(segments);
    const rms = createBbcRms({ contact: "pi@x.y", fetchImpl: f });
    await rms.nowPlaying("bbc_6music");
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(url).toBe("https://rms.api.bbc.co.uk/v2/services/bbc_6music/segments/latest");
    expect((init.headers as Record<string, string>)["user-agent"]).toMatch(/Shelf.*pi@x\.y/);
    rms.stop();
  });

  it("returns null on a non-200, so a bad id or an outage is 'ask the stream', not a throw", async () => {
    const rms = createBbcRms({ contact: "x@y.z", fetchImpl: rmsFetch("not found", 404) });
    await expect(rms.nowPlaying("bbc_radio_two")).resolves.toBeNull();
    rms.stop();
  });

  it("returns null when there is no music segment (talk on air)", async () => {
    const talk = JSON.stringify({ data: [{ segment_type: "speech", titles: { primary: "The News", secondary: null } }] });
    const rms = createBbcRms({ contact: "x@y.z", fetchImpl: rmsFetch(talk) });
    await expect(rms.nowPlaying("bbc_radio_two")).resolves.toBeNull();
    rms.stop();
  });

  it("never contacts a host other than rms.api.bbc.co.uk", async () => {
    const f = rmsFetch(segments);
    const rms = createBbcRms({ contact: "x@y.z", fetchImpl: f });
    await rms.nowPlaying("bbc_radio_two");
    for (const [url] of (f as unknown as ReturnType<typeof vi.fn>).mock.calls) {
      expect(new URL(url as string).host).toBe("rms.api.bbc.co.uk");
    }
    rms.stop();
  });
});

describe("schedule — today's programmes from RMS", () => {
  const rmsFetch = (body: string, status = 200) =>
    vi.fn(async () => new Response(body, { status })) as unknown as typeof fetch;

  it("maps each broadcast to start/end and programme/episode titles", async () => {
    const rms = createBbcRms({ contact: "x@y.z", fetchImpl: rmsFetch(scheduleBody) });
    const sched = await rms.schedule("bbc_radio_two");
    expect(sched).toHaveLength(13);
    // The first item in the fixture is OJ Borg's overnight show.
    expect(sched[0]).toEqual({
      start: "2026-09-08T23:00:00Z",
      end: "2026-09-09T02:00:00Z",
      title: "OJ Borg",
      subtitle: "Punderland XI: Radio 2 In The Park, Stirling",
    });
    rms.stop();
  });

  it("calls the inline-schedules endpoint for the service", async () => {
    const f = rmsFetch(scheduleBody);
    const rms = createBbcRms({ contact: "x@y.z", fetchImpl: f });
    await rms.schedule("bbc_6music");
    const [url] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(url).toBe("https://rms.api.bbc.co.uk/v2/experience/inline/schedules/bbc_6music");
    rms.stop();
  });

  it("caches per service for the TTL, then refetches", async () => {
    let clock = 0;
    const f = rmsFetch(scheduleBody);
    const rms = createBbcRms({ contact: "x@y.z", fetchImpl: f, now: () => clock });
    await rms.schedule("bbc_radio_two");
    await rms.schedule("bbc_radio_two");
    expect((f as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1); // served from cache
    clock += 31 * 60_000;
    await rms.schedule("bbc_radio_two");
    expect((f as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(2); // TTL passed
    rms.stop();
  });

  it("returns an empty schedule on a non-200 rather than throwing", async () => {
    const rms = createBbcRms({ contact: "x@y.z", fetchImpl: rmsFetch("nope", 404) });
    await expect(rms.schedule("bbc_radio_two")).resolves.toEqual([]);
    rms.stop();
  });

  it("returns empty for an id outside the allowlist without a request", async () => {
    const f = rmsFetch(scheduleBody);
    const rms = createBbcRms({ contact: "x@y.z", fetchImpl: f });
    await expect(rms.schedule("bbc_pirate")).resolves.toEqual([]);
    expect((f as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(0);
    rms.stop();
  });
});
