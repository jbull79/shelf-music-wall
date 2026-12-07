import { describe, expect, it, vi } from "vitest";
import { followAddress, RETRIES, RETRY_MS } from "./destinations.js";

describe("the speakers' address moving", () => {
  it("hands a Sonos in use the track again at the new address", async () => {
    const select = vi.fn(async () => ({ ok: true }));
    const log = vi.fn();
    followAddress({ current: () => "sonos:RINCON_1", select }, log)("http://192.168.1.218:8081");
    await vi.waitFor(() => expect(select).toHaveBeenCalledWith("sonos:RINCON_1"));
    expect(log).toHaveBeenCalledWith("network: speakers now fetch from http://192.168.1.218:8081");
  });

  it("searches for speakers again before handing over, so a speaker lost in the change is found (2026-10-27)", async () => {
    const order: string[] = [];
    const rediscover = vi.fn(async () => { order.push("search"); });
    const select = vi.fn(async () => { order.push("select"); return { ok: true }; });
    followAddress({ current: () => "sonos:RINCON_1", select }, vi.fn(), rediscover)("http://192.168.1.218:8081");
    await vi.waitFor(() => expect(select).toHaveBeenCalled());
    expect(order).toEqual(["search", "select"]);
  });

  it("a search that fails still hands over", async () => {
    const select = vi.fn(async () => ({ ok: true }));
    followAddress({ current: () => "sonos:RINCON_1", select }, vi.fn(), async () => { throw new Error("no"); })("http://a:8081");
    await vi.waitFor(() => expect(select).toHaveBeenCalledWith("sonos:RINCON_1"));
  });

  it("leaves every other output alone (Review Focus 4)", () => {
    for (const id of ["browser", "bt:AA:BB:CC:DD:EE:FF", "output:hifiberry"]) {
      const select = vi.fn(async () => ({ ok: true }));
      followAddress({ current: () => id, select }, vi.fn())("http://192.168.1.218:8081");
      expect(select).not.toHaveBeenCalled();
    }
  });

  it("a hand-over the router refuses is said, and tried again until it lands (review 2)", async () => {
    vi.useFakeTimers();
    const answers = [{ ok: false, reason: "that speaker is not responding" }, { ok: false, reason: "that speaker is not responding" }, { ok: true }];
    const select = vi.fn(async () => answers.shift() ?? { ok: true });
    const log = vi.fn();
    followAddress({ current: () => "sonos:RINCON_1", select }, log)("http://192.168.1.218:8081");
    await vi.advanceTimersByTimeAsync(0);
    expect(log).toHaveBeenCalledWith("network: could not hand the speaker the new address (that speaker is not responding) — trying again");
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(select).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(RETRY_MS * 5);
    expect(select).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it("gives up after its tries, and stops when the output moves or the address moves again", async () => {
    vi.useFakeTimers();
    const no = vi.fn(async () => ({ ok: false, reason: "x" }));
    const log = vi.fn();
    followAddress({ current: () => "sonos:RINCON_1", select: no }, log)("http://a:8081");
    await vi.advanceTimersByTimeAsync(RETRY_MS * (RETRIES + 3));
    expect(no).toHaveBeenCalledTimes(RETRIES + 1);
    expect(log).toHaveBeenLastCalledWith("network: gave up handing the speaker the new address — choose it again on the wall");

    let id = "sonos:RINCON_1";
    const moved = vi.fn(async () => ({ ok: false, reason: "x" }));
    followAddress({ current: () => id, select: moved }, vi.fn())("http://a:8081");
    await vi.advanceTimersByTimeAsync(0);
    id = "browser";
    await vi.advanceTimersByTimeAsync(RETRY_MS * 3);
    expect(moved).toHaveBeenCalledTimes(1);

    const again = vi.fn(async () => ({ ok: false, reason: "x" }));
    const follow = followAddress({ current: () => "sonos:RINCON_1", select: again }, vi.fn());
    follow("http://a:8081");
    await vi.advanceTimersByTimeAsync(0);
    follow("http://b:8081"); // the newer change takes over; the older's retries stop
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(again).toHaveBeenCalledTimes(3); // a, b, and b's one retry
    vi.useRealTimers();
  });

  it("with no address at all, says so and leaves the Sonos to the router's own fallback", () => {
    const select = vi.fn(async () => ({ ok: true }));
    const log = vi.fn();
    followAddress({ current: () => "sonos:RINCON_1", select }, log)(null);
    expect(select).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith("network: no LAN address — speakers cannot fetch from Shelf until one returns");
  });
});
