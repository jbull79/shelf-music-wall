import { describe, expect, it } from "vitest";
import { buildDidl, upnpDuration } from "./didl.js";

const track = {
  title: "Nude", artist: "Radiohead", album: "In Rainbows",
  durationS: 254, url: "http://192.168.1.218:8080/api/stream/h1%3Aabc", mimeType: "audio/mpeg",
};

describe("upnpDuration", () => {
  it("formats as H:MM:SS", () => {
    expect(upnpDuration(0)).toBe("0:00:00");
    expect(upnpDuration(254)).toBe("0:04:14");
    expect(upnpDuration(3671)).toBe("1:01:11");
  });

  it("never emits a negative or fractional duration", () => {
    expect(upnpDuration(-5)).toBe("0:00:00");
    expect(upnpDuration(9.7)).toBe("0:00:09");
  });
});

describe("buildDidl", () => {
  it("declares the mime type, which is the thing Sonos refuses without", () => {
    // Without protocolInfo carrying the type, a Sonos answers errorCode=714 and never fetches.
    expect(buildDidl(track)).toContain('protocolInfo="http-get:*:audio/mpeg:*"');
  });

  it("does not hardcode a type -- a mixed library serves more than mp3", () => {
    expect(buildDidl({ ...track, mimeType: "audio/flac" }))
      .toContain('protocolInfo="http-get:*:audio/flac:*"');
  });

  it("carries the duration, without which the speaker shows no length and cannot scrub", () => {
    expect(buildDidl(track)).toContain('duration="0:04:14"');
  });

  it("omits duration entirely for a live stream rather than claiming zero", () => {
    const didl = buildDidl({ ...track, durationS: null });
    expect(didl).not.toContain("duration=");
  });

  it("escapes titles, because apostrophes and ampersands are the normal case", () => {
    const didl = buildDidl({ ...track, title: "Guns N' Roses & Co", album: "<Album>" });
    expect(didl).toContain("Guns N&apos; Roses &amp; Co");
    expect(didl).toContain("&lt;Album&gt;");
    // The raw characters must not survive anywhere in the document.
    expect(didl).not.toContain("N' Roses");
    expect(didl).not.toContain("<Album>");
  });

  it("carries the url and the fields a speaker displays", () => {
    const didl = buildDidl(track);
    expect(didl).toContain(track.url);
    expect(didl).toContain("<dc:title>Nude</dc:title>");
    expect(didl).toContain("<upnp:album>In Rainbows</upnp:album>");
    expect(didl).toContain("object.item.audioItem.musicTrack");
  });
});
