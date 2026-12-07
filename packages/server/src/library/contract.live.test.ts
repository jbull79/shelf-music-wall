import { describe, expect, it } from "vitest";
import { createNavidromeProvider } from "./navidrome.js";

const url = process.env.NAVIDROME_URL;
const user = process.env.NAVIDROME_USER;
const password = process.env.NAVIDROME_PASSWORD;
const live = Boolean(url && user && password);

// Skipped unless the real stack is up. The recorded-fixture tests always run;
// this one is what catches an upstream change that fixtures would hide.
describe.skipIf(!live)("navidrome live contract", () => {
  // describe.skipIf still evaluates this body synchronously to register the
  // nested it()s (only their bodies are skipped), so this must not throw when
  // the env vars are unset — hence the fallbacks, which are never exercised
  // because no it() body runs in that case.
  const p = createNavidromeProvider({ baseUrl: url ?? "", user: user ?? "", password: password ?? "" });

  it("is healthy", async () => {
    await expect(p.health()).resolves.toMatchObject({ ok: true });
  });

  it("lists albums with the fields the catalog needs", async () => {
    const seen = [];
    for await (const a of p.listAlbums()) { seen.push(a); if (seen.length >= 5) break; }
    expect(seen.length).toBeGreaterThan(0);
    for (const a of seen) {
      expect(a.upstreamId).toBeTruthy();
      expect(a.title).toBeTruthy();
      expect(a.albumArtist).toBeTruthy();
    }
    // albumArtist falls back to "Unknown Artist" when Subsonic omits `artist` (real
    // libraries genuinely contain untagged albums), so the toBeTruthy() checks above
    // pass even if Navidrome renamed or dropped the `artist` field entirely — every
    // album would silently become "Unknown Artist" and nothing here would notice.
    // Assert that at least one sampled album carries a real artist, so a field rename
    // still fails this test. Do not "simplify" this back to a plain truthy check.
    expect(seen.some((a) => a.albumArtist !== "Unknown Artist")).toBe(true);
  });

  it("returns tracks for the first album", async () => {
    let firstId = "";
    for await (const a of p.listAlbums()) { firstId = a.upstreamId; break; }
    const { tracks } = await p.getAlbum(firstId);
    expect(tracks.length).toBeGreaterThan(0);
    // Same masking risk as albumArtist above: track.artist falls back to "Unknown
    // Artist" too. Assert at least one real value survives so an upstream rename of
    // the song-level `artist` field still fails this test.
    expect(tracks.some((t) => t.artist !== "Unknown Artist")).toBe(true);
  });

  it("returns decodable cover art", async () => {
    let coverId: string | null = null;
    for await (const a of p.listAlbums()) { coverId = a.coverArtId; if (coverId) break; }
    expect(coverId).toBeTruthy();
    const buf = await p.fetchArt(coverId!, 600);
    expect(buf.byteLength).toBeGreaterThan(1000);
  });
});
