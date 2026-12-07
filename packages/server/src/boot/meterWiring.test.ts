import { describe, expect, it, vi } from "vitest";
import type { MeterSource } from "../meter/capture.js";
import { createMeterWiring } from "./meterWiring.js";

const fakeMeter = () => ({ start: vi.fn(), stop: vi.fn(), onFrame: vi.fn() }) satisfies MeterSource;
const local = (output: () => string | null) => ({ kind: "local" as const, output });
const other = { kind: "browser" as const };

describe("meter wiring", () => {
  it("starts on a local output when demand is on, and stops when demand ends", () => {
    const m = fakeMeter(); const w = createMeterWiring(m);
    w.sinkChanged(local(() => "out.1"));
    expect(m.start).not.toHaveBeenCalled();
    w.demand(true);
    expect(m.start).toHaveBeenCalledWith("out.1");
    w.demand(false);
    expect(m.stop).toHaveBeenCalled();
  });

  it("stays stopped for a browser sink, and stops when the player swaps away from local", () => {
    const m = fakeMeter(); const w = createMeterWiring(m);
    w.demand(true);
    expect(m.start).not.toHaveBeenCalled();
    w.sinkChanged(local(() => "out.1"));
    expect(m.start).toHaveBeenCalledWith("out.1");
    m.stop.mockClear();
    w.sinkChanged(other);
    expect(m.stop).toHaveBeenCalled();
  });

  it("waits for the output to exist, then starts when the local sink reports it", () => {
    const m = fakeMeter(); let name: string | null = null; const w = createMeterWiring(m);
    w.demand(true); w.sinkChanged(local(() => name));
    expect(m.start).not.toHaveBeenCalled();
    name = "out.2"; w.refresh();
    expect(m.start).toHaveBeenCalledWith("out.2");
    name = null; w.refresh();
    expect(m.stop).toHaveBeenCalled();
  });

  it("an output change from a sink that is no longer current is ignored by refresh using the current one", () => {
    const m = fakeMeter(); const w = createMeterWiring(m);
    w.demand(true); w.sinkChanged(local(() => "a"));
    w.sinkChanged(local(() => "b"));
    expect(m.start).toHaveBeenLastCalledWith("b");
  });
});

describe("meter wiring on a Sonos", () => {
  const sonos = { kind: "sonos" as const };
  const song = { status: "playing", current: { workId: "a", streamPath: "/api/stream/a", durationS: 200 } };
  const radio = { status: "playing", current: { workId: "r", streamPath: "/api/radio/r", durationS: null } };
  const build = () => {
    const local = fakeMeter(); const fromFile = fakeMeter();
    const w = createMeterWiring(local, { source: fromFile, localBaseUrl: "http://127.0.0.1:8080" });
    return { local, fromFile, w };
  };

  it("works the meters out from the song's file while a meter shows", () => {
    const { local, fromFile, w } = build();
    w.sinkChanged(sonos); w.playerChanged(song);
    expect(fromFile.start).not.toHaveBeenCalled();
    w.demand(true);
    expect(fromFile.start).toHaveBeenCalledWith("http://127.0.0.1:8080/api/stream/a");
    expect(local.start).not.toHaveBeenCalled();
    w.demand(false);
    expect(fromFile.stop).toHaveBeenCalled();
  });

  it("moves on to the next song's file", () => {
    const { fromFile, w } = build();
    w.sinkChanged(sonos); w.demand(true); w.playerChanged(song);
    w.playerChanged({ status: "playing", current: { workId: "b", streamPath: "/api/stream/b", durationS: 100 } });
    expect(fromFile.start).toHaveBeenLastCalledWith("http://127.0.0.1:8080/api/stream/b");
  });

  it("stays still for a live stream on a Sonos that is not one of our stations: no length to line up with", () => {
    const { fromFile, w } = build();
    w.sinkChanged(sonos); w.demand(true); w.playerChanged(radio);
    expect(fromFile.start).not.toHaveBeenCalled();
  });

  // The owner 2026-10-29: the radio on a Sonos left the meters still. A station goes to the Sonos through
  // us, so its frames are made from the bytes as they go (meter/liveTimeline.ts)
  it("follows a station on a Sonos, from what it is sent", () => {
    const { fromFile, w } = build();
    w.sinkChanged(sonos); w.demand(true);
    w.playerChanged({ status: "playing", current: { workId: "station:8", streamPath: "/api/radio/stream/8", durationS: null } });
    expect(fromFile.start).toHaveBeenCalledWith("http://127.0.0.1:8080/api/radio/stream/8");
  });

  it("hands over to the local output's own sound, and back", () => {
    const { local, fromFile, w } = build();
    w.demand(true); w.playerChanged(song); w.sinkChanged(sonos);
    w.sinkChanged(local1);
    expect(fromFile.stop).toHaveBeenCalled();
    expect(local.start).toHaveBeenCalledWith("out.1");
    local.stop.mockClear();
    w.sinkChanged(sonos);
    expect(local.stop).toHaveBeenCalled();
    expect(fromFile.start).toHaveBeenLastCalledWith("http://127.0.0.1:8080/api/stream/a");
  });

  it("a podcast episode from the web is decoded from where it is", () => {
    const { fromFile, w } = build();
    w.sinkChanged(sonos); w.demand(true);
    w.playerChanged({ status: "playing", current: { workId: "p", streamPath: "https://feeds.example/ep1.mp3", durationS: 3600 } });
    expect(fromFile.start).toHaveBeenCalledWith("https://feeds.example/ep1.mp3");
  });

  it("stops when nothing plays", () => {
    const { fromFile, w } = build();
    w.sinkChanged(sonos); w.demand(true); w.playerChanged(song);
    fromFile.stop.mockClear();
    w.playerChanged({ status: "stopped", current: null });
    expect(fromFile.stop).toHaveBeenCalled();
  });
});
const local1 = local(() => "out.1");
