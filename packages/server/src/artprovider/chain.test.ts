import { describe, expect, it, vi } from "vitest";
import { createProviderChain, sourcesOf } from "./chain.js";
import type { ArtCandidate, ArtProvider } from "./types.js";

const candidate = (id: string, score = 1): ArtCandidate =>
  ({ id, title: "In Rainbows", artist: "Radiohead", trackCount: 10, score });

const stub = (name: string, over: Partial<ArtProvider> = {}): ArtProvider => ({
  name,
  findCandidates: async () => [],
  fetchArt: async () => Buffer.from(name),
  ...over,
});

const q = { artist: "Radiohead", album: "In Rainbows", trackCount: 10 };

describe("provider chain", () => {
  it("uses the first source that finds something", async () => {
    const second = vi.fn(async () => [candidate("b")]);
    const chain = createProviderChain([
      stub("first", { findCandidates: async () => [candidate("a")] }),
      stub("second", { findCandidates: second }),
    ]);
    const found = await chain.findCandidates(q);
    expect(found).toHaveLength(1);
    expect(second).not.toHaveBeenCalled();
  });

  // MusicBrainz answers 503 under load through no fault of ours. That is a reason to ask
  // someone else, not to give up on the album.
  it("moves on when a source errors, and says which one", async () => {
    const chain = createProviderChain([
      stub("musicbrainz", { findCandidates: async () => { throw new Error("HTTP 503"); } }),
      stub("itunes", { findCandidates: async () => [candidate("b")] }),
    ]);
    const found = await chain.findCandidates(q);
    expect(found).toHaveLength(1);
    expect(chain.lastError).toContain("musicbrainz");
  });

  it("moves on when a source simply has nothing", async () => {
    const chain = createProviderChain([
      stub("empty", { findCandidates: async () => [] }),
      stub("itunes", { findCandidates: async () => [candidate("b")] }),
    ]);
    expect(await chain.findCandidates(q)).toHaveLength(1);
  });

  it("returns nothing when every source fails", async () => {
    const chain = createProviderChain([
      stub("a", { findCandidates: async () => { throw new Error("down"); } }),
      stub("b", { findCandidates: async () => { throw new Error("also down"); } }),
    ]);
    expect(await chain.findCandidates(q)).toEqual([]);
    expect(chain.lastError).toContain("b: also down");
  });

  // Candidate ids mean nothing outside the provider that made them: one is a MusicBrainz
  // release id, another an artwork URL. Fetching from the wrong source would be nonsense.
  it("fetches each candidate from the source that produced it", async () => {
    const chain = createProviderChain([
      stub("first", { findCandidates: async () => { throw new Error("down"); } }),
      stub("second", { findCandidates: async () => [candidate("https://example/x.jpg")] }),
    ]);
    const [best] = await chain.findCandidates(q);
    expect(best!.id).toBe("1:https://example/x.jpg");
    expect((await chain.fetchArt(best!.id))!.toString()).toBe("second");
  });

  it("passes the provider's own id back unmangled", async () => {
    let seen = "";
    const chain = createProviderChain([
      stub("only", {
        findCandidates: async () => [candidate("mb-abc")],
        fetchArt: async (id) => { seen = id; return Buffer.from("x"); },
      }),
    ]);
    const [best] = await chain.findCandidates(q);
    await chain.fetchArt(best!.id);
    expect(seen).toBe("mb-abc");
  });

  it("does not relax the confidence a source reported", async () => {
    const chain = createProviderChain([
      stub("only", { findCandidates: async () => [candidate("a", 0.6)] }),
    ]);
    expect((await chain.findCandidates(q))[0]!.score).toBe(0.6);
  });
});

describe("handing out sources in turn", () => {
  it("asks every source in order, even after one found something", async () => {
    const chain = createProviderChain([
      stub("musicbrainz", { findCandidates: async () => [candidate("mb", 0.6)] }),
      stub("itunes", { findCandidates: async () => [candidate("it")] }),
    ]);
    const seen: string[] = [];
    for await (const s of chain.sources(q)) seen.push(`${s.provider.name}:${s.candidates.map((c) => c.id).join()}`);
    expect(seen).toEqual(["musicbrainz:mb", "itunes:it"]);
  });

  it("reports an erroring source and carries on", async () => {
    const chain = createProviderChain([
      stub("musicbrainz", { findCandidates: async () => { throw new Error("HTTP 503"); } }),
      stub("itunes", { findCandidates: async () => [candidate("it")] }),
    ]);
    const out = [];
    for await (const s of chain.sources(q)) out.push(s);
    expect(out[0]).toMatchObject({ candidates: [], error: "HTTP 503" });
    expect(out[1]!.candidates).toHaveLength(1);
  });

  it("stops asking when the caller stops reading", async () => {
    const second = vi.fn(async () => [candidate("it")]);
    const chain = createProviderChain([
      stub("musicbrainz", { findCandidates: async () => [candidate("mb")] }),
      stub("itunes", { findCandidates: second }),
    ]);
    for await (const _ of chain.sources(q)) break;
    expect(second).not.toHaveBeenCalled();
  });

  it("treats a lone provider as a chain of one", async () => {
    const out = [];
    for await (const s of sourcesOf(stub("only", { findCandidates: async () => [candidate("x")] }), q)) out.push(s);
    expect(out).toHaveLength(1);
    expect(out[0]!.provider.name).toBe("only");
  });
});
