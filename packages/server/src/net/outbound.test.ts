import { describe, expect, it, vi } from "vitest";
import { BlockedAddressError, assertPublicHost, guardedFetch, isPrivateAddress } from "./outbound.js";

const publicLookup = async () => [{ address: "93.184.216.34" }];

// A stub Response with just the surface guardedFetch reads.
const resp = (status: number, headers: Record<string, string> = {}): Response =>
  ({ status, headers: { get: (k: string) => headers[k.toLowerCase()] ?? null } }) as unknown as Response;

// The real guard, but with a lookup that keeps hostnames public; IP literals still self-classify.
const guard = (u: string): Promise<void> => assertPublicHost(u, publicLookup);

describe("guardedFetch re-applies the outbound guard to every redirect hop", () => {
  it("refuses a redirect to a private address instead of following it", async () => {
    const doFetch = vi.fn(async () => resp(302, { location: "http://192.168.1.1/admin" }));
    await expect(
      guardedFetch("http://station.example/live", {}, { doFetch: doFetch as unknown as typeof fetch, assertHost: guard }),
    ).rejects.toBeInstanceOf(BlockedAddressError);
    expect(doFetch).toHaveBeenCalledTimes(1);   // the origin, never the private target
  });

  it("makes each hop with redirect:manual, not follow", async () => {
    const doFetch = vi.fn(async () => resp(200));
    await guardedFetch("http://station.example/live", {}, { doFetch: doFetch as unknown as typeof fetch, assertHost: guard });
    expect((doFetch.mock.calls[0]![1] as RequestInit).redirect).toBe("manual");
  });

  it("follows a redirect to a public address and returns the final response", async () => {
    const doFetch = vi.fn()
      .mockResolvedValueOnce(resp(302, { location: "http://cdn.example/real" }))
      .mockResolvedValueOnce(resp(200));
    const res = await guardedFetch("http://station.example/live", {}, { doFetch: doFetch as unknown as typeof fetch, assertHost: guard });
    expect(res.status).toBe(200);
    expect(doFetch).toHaveBeenCalledTimes(2);
  });

  it("refuses a redirect loop rather than spinning", async () => {
    const doFetch = vi.fn(async () => resp(302, { location: "http://loop.example/again" }));
    await expect(
      guardedFetch("http://loop.example/again", {}, { doFetch: doFetch as unknown as typeof fetch, assertHost: guard, maxHops: 3 }),
    ).rejects.toBeInstanceOf(BlockedAddressError);
  });
});

describe("what the server will connect to on someone else's say-so", () => {
  describe("addresses it refuses", () => {
    it.each([
      ["loopback", "127.0.0.1"],
      ["loopback, unusually written", "127.1.2.3"],
      ["this network", "0.0.0.0"],
      ["private 10", "10.0.0.1"],
      ["private 172", "172.16.0.1"],
      ["private 172, top of range", "172.31.255.255"],
      ["private 192.168", "192.168.1.1"],
      ["link-local, and cloud metadata", "169.254.169.254"],
      ["carrier-grade NAT", "100.64.0.1"],
      ["multicast", "239.0.0.1"],
      ["v6 loopback", "::1"],
      ["v6 unspecified", "::"],
      ["v6 link-local", "fe80::1"],
      ["v6 unique local", "fd00::1"],
      ["a v4 private address wearing a v6 hat", "::ffff:192.168.1.1"],
    ])("%s", (_label, ip) => {
      expect(isPrivateAddress(ip)).toBe(true);
    });

    it("anything it cannot parse as an address at all", () => {
      expect(isPrivateAddress("not-an-address")).toBe(true);
      expect(isPrivateAddress("")).toBe(true);
    });
  });

  describe("addresses it allows", () => {
    it.each([
      ["an ordinary public v4", "93.184.216.34"],
      ["just outside the 172 private range", "172.32.0.1"],
      ["just below it", "172.15.255.255"],
      ["a public v6", "2606:2800:220:1:248:1893:25c8:1946"],
    ])("%s", (_label, ip) => {
      expect(isPrivateAddress(ip)).toBe(false);
    });
  });

  describe("resolving a host before connecting", () => {
    it("allows a name that resolves publicly", async () => {
      await expect(assertPublicHost("https://stream.example/live", publicLookup))
        .resolves.toBeUndefined();
    });

    it("refuses a name that resolves into the house", async () => {
      await expect(assertPublicHost("http://nas.local/x", async () => [{ address: "192.168.1.9" }]))
        .rejects.toBeInstanceOf(BlockedAddressError);
    });

    // Which address gets connected to is not ours to choose, so one bad answer is enough.
    it("refuses a name that resolves to a public and a private address", async () => {
      await expect(assertPublicHost("http://mixed.example/x", async () => [
        { address: "93.184.216.34" }, { address: "127.0.0.1" },
      ])).rejects.toBeInstanceOf(BlockedAddressError);
    });

    it("refuses an address literal without asking DNS", async () => {
      const never = async (): Promise<{ address: string }[]> => {
        throw new Error("should not have been asked");
      };
      await expect(assertPublicHost("http://169.254.169.254/latest/meta-data/", never))
        .rejects.toBeInstanceOf(BlockedAddressError);
      await expect(assertPublicHost("http://[::1]:8080/x", never))
        .rejects.toBeInstanceOf(BlockedAddressError);
    });

    it("allows a public address literal", async () => {
      await expect(assertPublicHost("http://93.184.216.34/live", async () => []))
        .resolves.toBeUndefined();
    });

    it("refuses a name that does not resolve", async () => {
      await expect(assertPublicHost("http://nope.invalid/x", async () => { throw new Error("x"); }))
        .rejects.toBeInstanceOf(BlockedAddressError);
      await expect(assertPublicHost("http://empty.invalid/x", async () => []))
        .rejects.toBeInstanceOf(BlockedAddressError);
    });

    it("refuses something that is not a URL", async () => {
      await expect(assertPublicHost("not a url", publicLookup))
        .rejects.toBeInstanceOf(BlockedAddressError);
    });

    // Which internal addresses exist is not something an error should confirm.
    it("does not say what it found", async () => {
      const err = await assertPublicHost("http://nas.local/x", async () => [{ address: "10.0.0.5" }])
        .catch((e: Error) => e);
      expect(err.message).not.toMatch(/10\.0\.0\.5/);
    });
  });
});
