import { describe, expect, it, vi } from "vitest";
import { createMediaSessions } from "../../player/mediaSessions.js";
import { createSonosSink } from "./index.js";
import type { SinkTrack } from "../types.js";

const track: SinkTrack = {
  workId: "h1:tr0", title: "Nude", artist: "Radiohead", album: "In Rainbows",
  durationS: 254, live: false,
};
const station: SinkTrack = {
  workId: "station:3", title: "BBC Radio 2", artist: "Pop", album: "GB",
  durationS: null, live: true,
};

/** Answers a HEAD with a type, and every SOAP post with success. */
function stub() {
  const calls: { url: string; body: string; action: string }[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "HEAD") {
      return new Response(null, { status: 200, headers: { "content-type": "audio/flac; charset=x" } });
    }
    calls.push({
      url, body: String(init?.body ?? ""),
      action: (init?.headers as Record<string, string> | undefined)?.soapaction ?? "",
    });
    return new Response("<ok/>", { status: 200 });
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}

const build = (over: Partial<Parameters<typeof createSonosSink>[0]> = {}) => {
  const { fetchImpl, calls } = stub();
  const sessions = createMediaSessions();
  const sink = createSonosSink({
    host: "192.168.1.33", mediaBaseUrl: "http://192.168.1.218:8080",
    sessions, fetchImpl, onError: () => {}, ...over,
  });
  return { sink, sessions, calls };
};

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe("sonos sink", () => {
  it("hands the speaker a session URL it can actually fetch, not a local path", async () => {
    const { sink, sessions, calls } = build();
    sink.send({ type: "load", streamUrl: "/api/stream/h1:tr0", positionS: 0, track });
    await settle();

    const set = calls.find((c) => c.action.includes("SetAVTransportURI"))!;
    expect(set.body).toContain("http://192.168.1.218:8080/media/");
    // Never the loopback or a bare path: the speaker is on the network, not on this machine.
    expect(set.body).not.toContain("127.0.0.1");
    // And the token it was given actually works, for this track only.
    const token = sessions.current()!;
    expect(sessions.allows(token, "h1:tr0")).toBe(true);
    expect(sessions.allows(token, "h1:other")).toBe(false);
  });

  it("asks what it is serving rather than assuming mp3", async () => {
    const { sink, calls } = build();
    sink.send({ type: "load", streamUrl: "/api/stream/h1:tr0", positionS: 0, track });
    await settle();
    // The stub says flac; the DIDL must say flac, or a mixed library plays as noise or not at all.
    expect(calls.find((c) => c.action.includes("SetAVTransportURI"))!.body)
      .toContain("audio/flac");
  });

  it("sends a station straight to its own URL, with no session at all", async () => {
    const { sink, sessions, calls } = build();
    sink.send({ type: "load", streamUrl: "https://stream.example/live.mp3", positionS: 0, track: station });
    await settle();

    expect(calls.find((c) => c.action.includes("SetAVTransportURI"))!.body)
      .toContain("https://stream.example/live.mp3");
    // Nothing of ours is being served, so nothing of ours needed permission.
    expect(sessions.current()).toBeNull();
  });

  it("sends a station we proxy through a session URL on the media base, not a bare proxy path", async () => {
    // A station whose bearer is not a manifest plays through our ICY proxy. That route is on the
    // loopback-only kiosk, so the speaker must be handed the session-scoped /media route (on the
    // companion, the LAN surface) instead -- P8 Phase 2. Regressed once: the speaker was handed
    // <media-base>/api/radio/stream/3, which the companion does not serve.
    const { sink, sessions, calls } = build();
    sink.send({ type: "load", streamUrl: "/api/radio/stream/3", positionS: 0, track: station });
    await settle();

    const body = calls.find((c) => c.action.includes("SetAVTransportURI"))!.body;
    expect(body).toContain("http://192.168.1.218:8080/media/");
    expect(body).toContain("station%3A3");
    expect(body).not.toContain("/api/radio/stream/");
    const token = sessions.current()!;
    expect(sessions.allows(token, "station:3")).toBe(true);
    expect(sessions.allows(token, "station:4")).toBe(false);
  });

  it("plays after loading, and pauses and resumes on command", async () => {
    const { sink, calls } = build();
    sink.send({ type: "load", streamUrl: "/api/stream/h1:tr0", positionS: 0, track });
    await settle();
    expect(calls.some((c) => c.action.includes("#Play"))).toBe(true);

    sink.send({ type: "pause" });
    await settle();
    expect(calls.some((c) => c.action.includes("#Pause"))).toBe(true);

    sink.send({ type: "resume" });
    await settle();
    expect(calls.filter((c) => c.action.includes("#Play")).length).toBeGreaterThanOrEqual(2);
  });

  it("stopping revokes the permission as well as silencing the speaker", async () => {
    const { sink, sessions, calls } = build();
    sink.send({ type: "load", streamUrl: "/api/stream/h1:tr0", positionS: 0, track });
    await settle();
    expect(sessions.current()).not.toBeNull();

    sink.send({ type: "stop" });
    await settle();
    expect(calls.some((c) => c.action.includes("#Stop"))).toBe(true);
    expect(sessions.current()).toBeNull();
  });

  it("closing lets the speaker go and revokes too", async () => {
    const { sink, sessions } = build();
    sink.send({ type: "load", streamUrl: "/api/stream/h1:tr0", positionS: 0, track });
    await settle();
    await sink.close!();
    expect(sessions.current()).toBeNull();
  });

  it("applies volume at the speaker, because it owns its own output", async () => {
    const { sink, calls } = build();
    await sink.setVolume!(0.42);
    await settle();
    expect(calls.find((c) => c.action.includes("SetVolume"))!.body)
      .toContain("<DesiredVolume>42</DesiredVolume>");
  });

  it("reports a refusal instead of throwing into the player", async () => {
    const errors: string[] = [];
    const fetchImpl = vi.fn(async (_u: string, init?: RequestInit) => {
      if (init?.method === "HEAD") return new Response(null, { status: 200 });
      return new Response("<errorCode>714</errorCode>", { status: 500 });
    }) as unknown as typeof fetch;
    const sink = createSonosSink({
      host: "h", mediaBaseUrl: "http://pi:8080", sessions: createMediaSessions(),
      fetchImpl, onError: (m) => errors.push(m), onLoadFailed: () => { failed += 1; },
    });
    let failed = 0;

    // A sink command is fire-and-forget; a speaker that refuses must not take the player with it.
    expect(() => sink.send({ type: "load", streamUrl: "/x", positionS: 0, track })).not.toThrow();
    await settle();
    expect(errors.join(" ")).toMatch(/714/);
    // ...but the player hears that nothing is playing, so it can pause and say why.
    expect(failed).toBe(1);
    sink.send({ type: "pause" });
    await settle();
    expect(failed).toBe(1); // only a refused load is a failed play
  });

  // Both of these were flagged by a security review of the commit, and both were real: they
  // weakened the one property the session model exists for -- that permission dies with the
  // thing it was granted for.

  it("revokes on stop even when the speaker refuses, because revoking cannot fail", async () => {
    const sessions = createMediaSessions();
    let refuse = false;
    const fetchImpl = vi.fn(async (_u: string, init?: RequestInit) => {
      if (init?.method === "HEAD") return new Response(null, { status: 200 });
      if (refuse) return new Response("<errorCode>701</errorCode>", { status: 500 });
      return new Response("<ok/>", { status: 200 });
    }) as unknown as typeof fetch;
    const sink = createSonosSink({
      host: "h", mediaBaseUrl: "http://pi:8080", sessions, fetchImpl, onError: () => {},
    });

    sink.send({ type: "load", streamUrl: "/api/stream/h1:tr0", positionS: 0, track });
    await settle();
    expect(sessions.current()).not.toBeNull();

    // The speaker has gone away -- which is exactly when a token left alive would matter.
    refuse = true;
    sink.send({ type: "stop" });
    await settle();
    expect(sessions.current()).toBeNull();
  });

  it("probes and session-wraps a podcast episode served by the shelf", async () => {
    const heads: string[] = [];
    const { fetchImpl, calls } = stub();
    const spy = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "HEAD") heads.push(url);
      return (fetchImpl as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
    }) as unknown as typeof fetch;
    const sessions = createMediaSessions();
    const sink = createSonosSink({ host: "h", mediaBaseUrl: "http://pi:8081", sessions, fetchImpl: spy, onError: () => {} });
    const episode: SinkTrack = { workId: "episode:7", title: "Ep", artist: "Show", album: "Host", durationS: 1800, live: false };
    sink.send({ type: "load", streamUrl: "/api/podcasts/episodes/7/audio", positionS: 0, track: episode });
    await settle();
    expect(heads).toEqual(["http://127.0.0.1:8080/api/podcasts/episodes/7/audio"]);
    expect(calls.map((c) => c.body).join(" ")).toMatch(/\/media\/[\w-]+\/episode%3A7/);
    expect(sessions.allows(sessions.current()!, "episode:7")).toBe(true);
  });

  it("revokes the previous track's session when a station takes over", async () => {
    const { sink, sessions } = build();
    sink.send({ type: "load", streamUrl: "/api/stream/h1:tr0", positionS: 0, track });
    await settle();
    const stale = sessions.current()!;
    expect(sessions.allows(stale, "h1:tr0")).toBe(true);

    // A station is fetched from its own address, so no new session is opened -- and the old one
    // must not simply be left behind to age out.
    sink.send({ type: "load", streamUrl: "https://stream.example/live.mp3", positionS: 0, track: station });
    await settle();
    expect(sessions.current()).toBeNull();
    expect(sessions.allows(stale, "h1:tr0")).toBe(false);
  });
});
