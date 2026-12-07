import { describe, expect, it, vi } from "vitest";
import { createLiveMediaBase, defaultRouteInterface, lanAddress, liveAddress, mediaBaseUrl, routeAddress } from "./mediaBase.js";

// /proc/net/route as the Pi writes it: tab-separated, hex, little-endian addresses.
const HEAD = "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\n";
const row = (iface: string, dest: string, metric: number, flags = "0003") =>
  `${iface}\t${dest}\t0101A8C0\t${flags}\t0\t0\t${metric}\t${dest === "00000000" ? "00000000" : "00FFFFFF"}\t0\t0\t0\n`;
const BOTH = HEAD + row("eth0", "00000000", 100) + row("wlan0", "00000000", 600) + row("eth0", "0001A8C0", 100) + row("wlan0", "0001A8C0", 600);
const WIFI_ONLY = HEAD + row("wlan0", "00000000", 600) + row("wlan0", "0001A8C0", 600);

describe("the live link", () => {
  it("is the interface carrying the default route, the lowest metric winning", () => {
    expect(defaultRouteInterface(BOTH)).toBe("eth0");
    expect(defaultRouteInterface(WIFI_ONLY)).toBe("wlan0");
    // the order in the file does not matter, the metric does
    expect(defaultRouteInterface(HEAD + row("wlan0", "00000000", 600) + row("eth0", "00000000", 100))).toBe("eth0");
  });

  it("ignores a default route that is down, and says nothing with no default route", () => {
    expect(defaultRouteInterface(HEAD + row("eth0", "00000000", 100, "0002") + row("wlan0", "00000000", 600))).toBe("wlan0");
    expect(defaultRouteInterface(HEAD + row("eth0", "0001A8C0", 100))).toBeNull();
    expect(defaultRouteInterface("")).toBeNull();
  });

  it("gives that interface's address", () => {
    const ifs = { eth0: [iface("192.168.1.217")], wlan0: [iface("192.168.1.218")], docker0: [iface("172.17.0.1")] };
    expect(routeAddress(BOTH, ifs)).toBe("192.168.1.217");
    expect(routeAddress(WIFI_ONLY, ifs)).toBe("192.168.1.218");
    // no default route (a LAN with no internet): the first LAN address, as before
    expect(routeAddress(HEAD, { eth0: [iface("192.168.1.217")] })).toBe("192.168.1.217");
  });

  it("with no default route never names a bridge, a veth or a tunnel (review 1)", () => {
    // the seconds after the cable is pulled with Wi-Fi held off: no default route at all
    const ifs = {
      "br-0a1b2c": [iface("172.18.0.1")], docker0: [iface("172.17.0.1")], tailscale0: [iface("100.101.102.103")],
      veth12ab: [iface("169.254.3.3")], eth0: [iface("192.168.1.217")],
    };
    expect(routeAddress(HEAD, ifs)).toBe("192.168.1.217");
    // a default route through a tunnel (a Tailscale exit node) is no address for a speaker either
    expect(routeAddress(HEAD + row("tailscale0", "00000000", 50) + row("eth0", "00000000", 100), ifs)).toBe("192.168.1.217");
    const { eth0: _, ...virtual } = ifs;
    expect(routeAddress(HEAD, virtual)).toBeNull();
    expect(lanAddress({ bridge100: [iface("192.168.64.1")], utun3: [iface("10.0.0.2")], en0: [iface("192.168.1.20")] })).toBe("192.168.1.20");
  });

  it("is believed in a container only with host networking", () => {
    const ifs = { eth0: [iface("192.168.1.217")] };
    expect(liveAddress({ hostNetwork: true, contained: true, readRoute: () => BOTH, interfaces: () => ifs })()).toBe("192.168.1.217");
    expect(liveAddress({ hostNetwork: false, contained: true, readRoute: () => BOTH, interfaces: () => ifs })()).toBeNull();
    expect(liveAddress({ hostNetwork: false, contained: false, readRoute: () => { throw new Error("no /proc on a Mac"); }, interfaces: () => ifs })()).toBe("192.168.1.217");
  });

  it("follows the link, saying so once per change", () => {
    let addr: string | null = "192.168.1.217";
    const onChange = vi.fn();
    const live = createLiveMediaBase({ explicit: "", port: 8081, read: () => addr, onChange });
    expect(live.current()).toBe("http://192.168.1.217:8081");
    live.check();
    expect(onChange).not.toHaveBeenCalled();
    addr = "192.168.1.218";
    live.check();
    live.check();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("http://192.168.1.218:8081");
    expect(live.current()).toBe("http://192.168.1.218:8081");
    addr = null;
    live.check();
    expect(live.current()).toBeNull();
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("an explicit address wins and never moves", () => {
    const onChange = vi.fn();
    const read = vi.fn(() => "192.168.1.218");
    const live = createLiveMediaBase({ explicit: "http://shelf.local:8081/", port: 8081, read, onChange });
    live.check();
    expect(live.current()).toBe("http://shelf.local:8081");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("re-reads on a timer once started, and stops", () => {
    vi.useFakeTimers();
    let addr = "192.168.1.217";
    const onChange = vi.fn();
    const live = createLiveMediaBase({ explicit: "", port: 8081, read: () => addr, onChange, intervalMs: 5000 });
    live.start();
    addr = "192.168.1.218";
    vi.advanceTimersByTime(5000);
    expect(onChange).toHaveBeenCalledTimes(1);
    live.stop();
    addr = "192.168.1.219";
    vi.advanceTimersByTime(20_000);
    expect(onChange).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});

const iface = (address: string, over: Partial<{ family: string | number; internal: boolean }> = {}) =>
  ({ address, family: "IPv4", internal: false, ...over });

describe("the address a speaker can reach us on", () => {
  it("picks the LAN address, never the loopback", () => {
    // The whole point: a Sonos fetching "127.0.0.1" fetches from itself.
    expect(lanAddress({
      lo0: [iface("127.0.0.1", { internal: true })],
      eth0: [iface("192.168.1.218")],
    })).toBe("192.168.1.218");
  });

  it("ignores IPv6, because the stream URL is handed to a device that may not speak it", () => {
    expect(lanAddress({
      eth0: [iface("fe80::1", { family: "IPv6" }), iface("192.168.1.218")],
    })).toBe("192.168.1.218");
  });

  it("ignores a self-assigned address, which means DHCP failed", () => {
    expect(lanAddress({ eth0: [iface("169.254.10.2")] })).toBeNull();
  });

  it("is stable across restarts rather than following enumeration order", () => {
    const a = lanAddress({ wlan0: [iface("192.168.1.9")], eth0: [iface("192.168.1.218")] });
    const b = lanAddress({ eth0: [iface("192.168.1.218")], wlan0: [iface("192.168.1.9")] });
    expect(a).toBe(b);
    expect(a).toBe("192.168.1.218");
  });

  it("says nothing rather than guessing when there is no LAN address at all", () => {
    expect(lanAddress({ lo0: [iface("127.0.0.1", { internal: true })] })).toBeNull();
  });

  describe("the base URL", () => {
    it("builds one from the LAN address and the port we listen on", () => {
      expect(mediaBaseUrl("", 8080, "192.168.1.218")).toBe("http://192.168.1.218:8080");
    });

    it("lets the deployment override the guess, trailing slash and all", () => {
      // Behind a router, or where the guess picks the wrong interface, a person has to be
      // able to say -- and the sink joins paths on, so the slash must not double up.
      expect(mediaBaseUrl("http://shelf.local:8080/", 8080, "192.168.1.218"))
        .toBe("http://shelf.local:8080");
    });

    it("is null where there is no address, rather than handing out a URL that cannot work", () => {
      expect(mediaBaseUrl("", 8080, null)).toBeNull();
    });
  });
});

/**
 * Found on the Pi, not here. The first deploy logged "speakers will fetch from
 * http://172.18.0.4:8080" — the Docker bridge, which is a perfectly ordinary non-internal
 * IPv4 and utterly unreachable from a speaker in the kitchen.
 */
describe("inside a container the guess is worthless", () => {
  it("offers nothing rather than the address of a bridge", () => {
    expect(mediaBaseUrl("", 8080, "172.18.0.4", true)).toBeNull();
  });

  it("still takes the explicit setting, which is how a container is meant to be told", () => {
    expect(mediaBaseUrl("http://192.168.1.218:8080", 8080, "172.18.0.4", true))
      .toBe("http://192.168.1.218:8080");
  });

  it("keeps guessing where the guess can be right", () => {
    expect(mediaBaseUrl("", 8080, "192.168.1.218", false)).toBe("http://192.168.1.218:8080");
  });
});
