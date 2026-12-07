import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../index.js";
import type { Destination } from "../player/destinations.js";
import type { DestinationRouter } from "../player/routing.js";

let app: ReturnType<typeof buildServer>;

const listing: Destination[] = [
  { id: "browser", kind: "browser", name: "This screen", detail: "The wall's own speakers", available: true, selected: true },
  { id: "sonos:RINCON_AAA", kind: "sonos", name: "Kitchen", detail: "Sonos One", available: true, selected: false },
];

function router(over: Partial<DestinationRouter> = {}): DestinationRouter {
  return {
    list: () => listing,
    current: () => "browser",
    select: vi.fn(async () => ({ ok: true })),
    restore: vi.fn(async () => {}),
    stop: vi.fn(),
    ...over,
  };
}

const build = (r: DestinationRouter) => buildServer({ destinations: r });

afterEach(async () => { await app?.close(); });

describe("destinations API", () => {
  it("lists what the music can come out of, and which is chosen", async () => {
    app = build(router());
    const res = await app.inject({ url: "/api/destinations" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ destinations: listing, selected: "browser" });
  });

  it("changes the destination", async () => {
    const select = vi.fn(async () => ({ ok: true }));
    app = build(router({ select }));
    const res = await app.inject({
      method: "POST", url: "/api/player/destination", payload: { id: "sonos:RINCON_AAA" },
    });
    expect(res.statusCode).toBe(200);
    expect(select).toHaveBeenCalledWith("sonos:RINCON_AAA");
  });

  /**
   * A speaker that is off is an ordinary state, not a server fault. It has to come back as
   * something the picker can show the person who just tapped it.
   */
  it("says why a destination could not be taken, rather than failing opaquely", async () => {
    app = build(router({ select: vi.fn(async () => ({ ok: false, reason: "that speaker is not responding" })) }));
    const res = await app.inject({
      method: "POST", url: "/api/player/destination", payload: { id: "sonos:RINCON_GONE" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/not responding/);
  });

  it("rejects a request with no destination in it", async () => {
    app = build(router());
    const res = await app.inject({ method: "POST", url: "/api/player/destination", payload: {} });
    expect(res.statusCode).toBe(400);
  });

  it("is absent entirely where nothing can be chosen", async () => {
    app = buildServer({});
    const res = await app.inject({ url: "/api/destinations" });
    expect(res.statusCode).toBe(404);
    await app.close();
    app = build(router());
  });
});
