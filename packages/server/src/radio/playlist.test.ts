import { describe, expect, it } from "vitest";
import { firstStreamUrl, isHlsBody, isManifest, looksLikePlaylist } from "./playlist.js";

describe("telling a stream from a file that names one", () => {
  describe("manifests, which must never be proxied", () => {
    it.each([
      ["HLS", "http://x/live.m3u8"],
      ["HLS with a query", "http://x/live.m3u8?token=abc"],
      ["DASH", "http://x/live.mpd"],
      // The BBC's real one, which is how this was found the hard way.
      ["the BBC's", "http://as-hls-ww-live.akamaized.net/x/bbc_radio_two-audio%3d128000.norewind.m3u8"],
    ])("recognises %s", (_label, url) => {
      expect(isManifest(url)).toBe(true);
    });

    it.each([
      "http://x/stream.mp3", "http://x/live", "http://x/listen.pls", "http://x/stream.m3u",
    ])("leaves %s alone", (url) => {
      expect(isManifest(url)).toBe(false);
    });
  });

  describe("what a playlist looks like", () => {
    it("recognises a PLS", () => {
      const body = "[playlist]\nNumberOfEntries=1\nFile1=http://stream.example/live\n";
      expect(looksLikePlaylist("audio/x-scpls", body)).toBe(true);
      expect(firstStreamUrl(body)).toBe("http://stream.example/live");
    });

    it("recognises a plain M3U", () => {
      const body = "#EXTM3U\n#EXTINF:-1,A Station\nhttp://stream.example/live\n";
      expect(looksLikePlaylist("audio/x-mpegurl", body)).toBe(true);
      expect(firstStreamUrl(body)).toBe("http://stream.example/live");
    });

    // The extension lies both ways, so the tags decide. An HLS body must never be treated as
    // a playlist to resolve: its segment lines are relative and mean nothing on their own.
    it("does not mistake HLS for a playlist, whatever it is served as", () => {
      const hls = "#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:6.4,\nsegment-1.ts\n";
      expect(isHlsBody(hls)).toBe(true);
      expect(looksLikePlaylist("audio/x-mpegurl", hls)).toBe(false);
      expect(looksLikePlaylist("text/plain", hls)).toBe(false);
    });

    it("recognises an ASX", () => {
      const body = '<asx version="3.0"><entry><ref href="http://stream.example/live"/></entry></asx>';
      expect(looksLikePlaylist("video/x-ms-asf", body)).toBe(true);
      expect(firstStreamUrl(body)).toBe("http://stream.example/live");
    });

    it("recognises an XSPF", () => {
      const body = "<playlist><trackList><track><location>http://stream.example/live</location>"
        + "</track></trackList></playlist>";
      expect(looksLikePlaylist("application/xspf+xml", body)).toBe(true);
      expect(firstStreamUrl(body)).toBe("http://stream.example/live");
    });

    // Hosts serve playlists as text/plain, or with no content type at all.
    it("recognises one served with a careless content type", () => {
      const body = "http://stream.example/live\n";
      expect(looksLikePlaylist("text/plain", body)).toBe(true);
      expect(looksLikePlaylist("", body)).toBe(true);
    });

    it("does not treat audio as a playlist", () => {
      expect(looksLikePlaylist("audio/mpeg", "frames")).toBe(false);
      expect(looksLikePlaylist("application/ogg", "OggS")).toBe(false);
    });
  });

  describe("which stream a playlist names", () => {
    // Mirrors of one stream, in the order the broadcaster wants them tried.
    it("takes the first entry, not a later one", () => {
      const body = "[playlist]\nFile1=http://first.example/live\nFile2=http://second.example/live\n";
      expect(firstStreamUrl(body)).toBe("http://first.example/live");
    });

    it("skips comments in an M3U", () => {
      const body = "#EXTM3U\n# a comment\n\nhttp://stream.example/live\n";
      expect(firstStreamUrl(body)).toBe("http://stream.example/live");
    });

    // Same rule as everywhere else: a playlist is a stranger's file and does not get to name
    // a scheme we would not otherwise fetch.
    it.each(["file:///etc/passwd", "ftp://host/x", "javascript:alert(1)"])(
      "refuses %s inside a playlist", (url) => {
        expect(firstStreamUrl(`[playlist]\nFile1=${url}\n`)).toBeNull();
      });

    it("is null for a playlist naming nothing", () => {
      expect(firstStreamUrl("[playlist]\nNumberOfEntries=0\n")).toBeNull();
      expect(firstStreamUrl("")).toBeNull();
    });
  });
});
