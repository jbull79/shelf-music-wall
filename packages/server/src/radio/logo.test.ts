import { describe, expect, it, vi } from "vitest";
import { assertPublicHost } from "../net/outbound.js";
import { MIN_LOGO_PX, fetchStationLogo, stationArtId } from "./logo.js";

const ok = (body: Buffer, type = "image/png"): Response => ({
  ok: true, status: 200,
  headers: { get: (n: string) => (n.toLowerCase() === "content-type" ? type : null) },
  arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
}) as unknown as Response;

const redirectTo = (location: string): Response =>
  ({ ok: false, status: 302, headers: { get: (n: string) => (n.toLowerCase() === "location" ? location : null) } }) as unknown as Response;

const anyHost = async (): Promise<void> => {};

describe("a station's logo does not follow a redirect onto the LAN", () => {
  it("refuses a 302 to a private address instead of fetching it", async () => {
    const fetchImpl = vi.fn(async () => redirectTo("http://192.168.1.1/logo.png"));
    const got = await fetchStationLogo("https://cdn.example/logo.png", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      assertHost: (u) => assertPublicHost(u, async () => [{ address: "93.184.216.34" }]),
    });
    expect(got).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);   // the origin only, never the private target
  });
});

describe("a station's logo", () => {
  it("fetches an image and hands back the bytes", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const got = await fetchStationLogo("https://cdn.example/logo.png", {
      fetchImpl: (async () => ok(png)) as unknown as typeof fetch, assertHost: anyHost,
    });
    expect(got?.image).toEqual(png);
    expect(got?.contentType).toBe("image/png");
  });

  it("asks for an image, and says who is asking", async () => {
    const fetchImpl = vi.fn(async () => ok(Buffer.from([1])));
    await fetchStationLogo("https://cdn.example/logo.png", {
      fetchImpl: fetchImpl as unknown as typeof fetch, assertHost: anyHost,
    });
    const init = fetchImpl.mock.calls[0]![1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(headers.accept).toBe("image/*");
    expect(headers["user-agent"]).toContain("Shelf");
  });

  it.each([null, ""])("is null when there is no URL at all (%j)", async (url) => {
    expect(await fetchStationLogo(url, { assertHost: anyHost })).toBeNull();
  });

  // A URL a person supplied is not a licence to fetch things on the LAN this server sits on.
  it("refuses a host the outbound guard rejects, without asking the network", async () => {
    const fetchImpl = vi.fn();
    expect(await fetchStationLogo("http://192.168.1.1/logo.png", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      assertHost: async () => { throw new Error("blocked"); },
    })).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  // Stations list logo URLs that died years ago, and hosts answer 200 with an error page.
  it("refuses anything that is not an image", async () => {
    expect(await fetchStationLogo("https://cdn.example/gone", {
      fetchImpl: (async () => ok(Buffer.from("<html>Not found</html>"), "text/html")) as unknown as typeof fetch,
      assertHost: anyHost,
    })).toBeNull();
  });

  it("is null for a dead link rather than throwing", async () => {
    expect(await fetchStationLogo("https://cdn.example/logo.png", {
      fetchImpl: (async () => ({ ok: false, status: 404 }) as unknown as Response) as unknown as typeof fetch,
      assertHost: anyHost,
    })).toBeNull();
    expect(await fetchStationLogo("https://cdn.example/logo.png", {
      fetchImpl: (async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch,
      assertHost: anyHost,
    })).toBeNull();
  });

  it("refuses a file too large to be a logo", async () => {
    const huge = Buffer.alloc(5 * 1024 * 1024);
    expect(await fetchStationLogo("https://cdn.example/huge.png", {
      fetchImpl: (async () => ok(huge)) as unknown as typeof fetch, assertHost: anyHost,
    })).toBeNull();
  });

  it("refuses an empty body served as an image", async () => {
    expect(await fetchStationLogo("https://cdn.example/empty.png", {
      fetchImpl: (async () => ok(Buffer.alloc(0))) as unknown as typeof fetch, assertHost: anyHost,
    })).toBeNull();
  });

  // Keyed apart from the shelf item id: the art cache allows a prefix of at most four
  // characters, and `station:` is seven.
  it("keys art under a work id the art cache will accept", () => {
    expect(stationArtId(7)).toBe("st:7");
    expect(/^[a-z][a-z0-9]{0,3}:[A-Za-z0-9._-]{1,128}$/.test(stationArtId(7))).toBe(true);
  });

  it("has a floor low enough for a logo and high enough to exclude a favicon", () => {
    expect(MIN_LOGO_PX).toBeGreaterThan(64);
    expect(MIN_LOGO_PX).toBeLessThan(300);
  });
});
