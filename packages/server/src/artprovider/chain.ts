import type { ArtCandidate, ArtProvider, LookupQuery } from "./types.js";

export interface SourceResult { provider: ArtProvider; candidates: ArtCandidate[]; error?: string }
export interface SourcedProvider extends ArtProvider { sources(q: LookupQuery): AsyncIterable<SourceResult> }

/**
 * Each source's answer in turn, lazily. The upgrade stops reading once it has a cover, so a
 * source is only asked when every one before it failed to produce one that is confident and
 * big enough -- not merely when it found nothing, which is what findCandidates does.
 */
async function* askInTurn(providers: readonly ArtProvider[], q: LookupQuery): AsyncGenerator<SourceResult> {
  for (const provider of providers) {
    try {
      yield { provider, candidates: await provider.findCandidates(q) };
    } catch (e) {
      yield { provider, candidates: [], error: e instanceof Error ? e.message : String(e) };
    }
  }
}

/** Sources for any provider: a chain's own, or a lone provider as a chain of one. */
export function sourcesOf(provider: ArtProvider, q: LookupQuery): AsyncIterable<SourceResult> {
  return "sources" in provider && typeof (provider as SourcedProvider).sources === "function"
    ? (provider as SourcedProvider).sources(q)
    : askInTurn([provider], q);
}

/**
 * Tries each source in turn, and treats a source that is down as a source that is silent.
 *
 * MusicBrainz answers 503 "currently busy" under load, and the Cover Art Archive has no
 * sleeve at all for a great many releases -- 362 of 407 albums came back unimproved on the
 * first full run. Neither is a reason to give up on the album, so a provider that errors or
 * finds nothing simply hands on to the next.
 *
 * The certainty rule is not relaxed by having more sources. Each provider applies the same
 * test, and this only decides who gets asked; a second opinion is another chance at a right
 * answer, never a lower bar for a wrong one.
 */
export function createProviderChain(providers: readonly ArtProvider[]): SourcedProvider & {
  lastError: string | null;
} {
  let lastError: string | null = null;

  return {
    name: providers.map((p) => p.name).join("+"),
    get lastError() { return lastError; },

    sources(q) { return askInTurn(providers, q); },

    async findCandidates(q): Promise<ArtCandidate[]> {
      lastError = null;
      for (const [index, provider] of providers.entries()) {
        try {
          const found = await provider.findCandidates(q);
          // Ids are prefixed with the provider's position so fetchArt can hand each candidate
          // back to the source that produced it -- they are only meaningful to their own.
          if (found.length > 0) return found.map((c) => ({ ...c, id: `${index}:${c.id}` }));
        } catch (e) {
          lastError = `${provider.name}: ${e instanceof Error ? e.message : String(e)}`;
        }
      }
      return [];
    },

    async fetchArt(id: string): Promise<Buffer | null> {
      const split = id.indexOf(":");
      const index = Number(id.slice(0, split));
      const provider = providers[index];
      if (!provider) throw new Error(`no provider for candidate ${id}`);
      return provider.fetchArt(id.slice(split + 1));
    },
  };
}
