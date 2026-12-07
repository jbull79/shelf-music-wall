import { describe, expect, it } from "vitest";
import type { Sink, SinkCommand } from "./types.js";

/**
 * A television is the sink shape we do not build in P1 but must not design out: it is handed a
 * URL, told to start, and then polled -- no audio stream is routed through us at all. See
 * docs/superpowers/specs/stretch-goals.md S3.
 *
 * This file is a compile-time guard, not a feature. If `Sink` grows a member that only a local
 * audio sink could implement, this stops compiling, and that is the signal to reconsider rather
 * than to widen this stub.
 */
function createPretendTelevisionSink(send: (cmd: SinkCommand) => void): Sink {
  return {
    name: "pretend-television",
    // A TV fetches the media itself; nothing decodes on our side.
    send(cmd) { send(cmd); },
  };
}

describe("Sink stays device-agnostic", () => {
  it("can describe a device that fetches its own media", () => {
    const seen: SinkCommand[] = [];
    const tv = createPretendTelevisionSink((c) => seen.push(c));
    tv.send({ type: "load", streamUrl: "/api/stream/h1:whatever" });
    tv.send({ type: "pause" });
    expect(seen.map((c) => c.type)).toEqual(["load", "pause"]);
  });
});
