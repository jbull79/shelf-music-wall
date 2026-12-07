import { afterEach, describe, expect, it, vi } from "vitest";
import { bars, createNetworkApi, joinFailure, security, tsState, CUT_OFF, HELD, NOT_AVAILABLE, WRONG_PASSWORD } from "./api.js";
import type { JoinOutcome, Nm, RawAp, RawDevice, Saved, Tailscaled, TsStatus } from "./types.js";

const ETH: RawDevice = { path: "/d/eth0", iface: "eth0", kind: "ethernet", state: 100, carrier: true, address: "192.168.1.217", ssid: null, strength: null };
const WLAN: RawDevice = { path: "/d/wlan0", iface: "wlan0", kind: "wifi", state: 100, carrier: null, address: "192.168.1.218", ssid: "Home Wi-Fi", strength: 70 };
const ap = (ssid: string, strength: number, over: Partial<RawAp> = {}): RawAp =>
  ({ path: `/ap/${ssid}/${strength}`, ssid, strength, privacy: true, wpaFlags: 0, rsnFlags: 0x100, ...over });

function fakeNm(o: { devices?: RawDevice[]; aps?: RawAp[]; saved?: Saved[]; wireless?: boolean; outcome?: JoinOutcome } = {}): Nm & { calls: string[] } {
  const calls: string[] = [];
  let wireless = o.wireless ?? true;
  return {
    calls,
    devices: async () => o.devices ?? [ETH, WLAN],
    wirelessEnabled: async () => wireless,
    setWirelessEnabled: async (on) => { wireless = on; calls.push(`wireless ${on}`); },
    requestScan: async (d) => { calls.push(`scan ${d}`); },
    accessPoints: async () => o.aps ?? [],
    saved: async () => o.saved ?? [],
    addAndActivate: async (d, a, ssid, sec, pw) => { calls.push(`add ${d} ${a} ${ssid} ${sec} ${pw === null ? "nopw" : "pw"}`); return { uuid: "new-uuid", outcome: o.outcome ?? { ok: true } }; },
    activate: async (uuid, d) => { calls.push(`activate ${uuid} ${d}`); return o.outcome ?? { ok: true }; },
    deleteConnection: async (uuid) => { calls.push(`delete ${uuid}`); },
  };
}

function fakeTs(statuses: (TsStatus | Error)[]): Tailscaled & { calls: string[] } {
  const calls: string[] = [];
  let i = 0;
  return {
    calls,
    status: async () => { const s = statuses[Math.min(i++, statuses.length - 1)]!; if (s instanceof Error) throw s; return s; },
    setRunning: async (on) => { calls.push(`running ${on}`); },
    loginInteractive: async () => { calls.push("login"); },
    logout: async () => { calls.push("logout"); },
  };
}

const setting = (on = true) => {
  let v = on;
  return { get: () => v, set: vi.fn(async (x: boolean) => { v = x; }) };
};

describe("the pure parts", () => {
  it("turns a signal into bars", () => {
    expect([80, 60, 40, 20, 5].map(bars)).toEqual([4, 3, 2, 1, 0]);
    expect([75, 50, 30, 10].map(bars)).toEqual([4, 3, 2, 1]);
  });

  it("tells what security a network needs", () => {
    expect(security(ap("a", 50, { privacy: false, rsnFlags: 0 }))).toBe("open");
    expect(security(ap("a", 50, { rsnFlags: 0x100 }))).toBe("psk");
    expect(security(ap("a", 50, { rsnFlags: 0, wpaFlags: 0x100 }))).toBe("psk");
    expect(security(ap("a", 50, { rsnFlags: 0x400 }))).toBe("sae");
    expect(security(ap("a", 50, { rsnFlags: 0x500 }))).toBe("psk"); // WPA2/WPA3 mixed: PSK reaches it
    expect(security(ap("a", 50, { rsnFlags: 0x200 }))).toBe("unsupported"); // 802.1X
    expect(security(ap("a", 50, { rsnFlags: 0, wpaFlags: 0 }))).toBe("unsupported"); // WEP
  });

  it("says a wrong password in plain words", () => {
    for (const r of [7, 8, 9]) expect(joinFailure(r)).toBe(WRONG_PASSWORD);
    expect(joinFailure(53)).toMatch(/couldn't join/i);
  });

  it("maps tailscaled's backend state", () => {
    expect(tsState("Running")).toBe("on");
    expect(tsState("Stopped")).toBe("off");
    expect(tsState("NeedsLogin")).toBe("signed-out");
    expect(tsState("NoState")).toBe("signed-out");
    expect(tsState("Starting")).toBe("starting");
    expect(tsState("NeedsMachineAuth")).toBe("starting");
  });
});

describe("status", () => {
  it("reports the cable, the Wi-Fi and the networks, one row per name, strongest first", async () => {
    const nm = fakeNm({
      aps: [ap("Home Wi-Fi", 40), ap("Home Wi-Fi", 70), ap("", 90), ap("Cafe", 55, { privacy: false, rsnFlags: 0 }), ap("Neighbour", 80)],
      saved: [{ uuid: "u1", ssid: "Home Wi-Fi" }, { uuid: "u2", ssid: "Cafe" }],
    });
    const s = await createNetworkApi(nm, null, setting(false)).status();
    expect(s.nm).toBe(true);
    expect(s.wired).toEqual({ present: true, connected: true, address: "192.168.1.217" });
    expect(s.wifi).toEqual({ present: true, enabled: true, held: false, ssid: "Home Wi-Fi", signal: 70, address: "192.168.1.218" });
    expect(s.networks).toEqual([
      { ssid: "Neighbour", signal: 80, bars: 4, secure: true, connected: false, saved: false },
      { ssid: "Home Wi-Fi", signal: 70, bars: 3, secure: true, connected: true, saved: true },
      { ssid: "Cafe", signal: 55, bars: 3, secure: false, connected: false, saved: true },
    ]);
  });

  it("is held off while cabled with the setting on, and not when the cable is out", async () => {
    const held = await createNetworkApi(fakeNm({ wireless: false }), null, setting(true)).status();
    expect(held.wifi.held).toBe(true);
    expect(held.offWhenCabled).toBe(true);
    const unplugged = { ...ETH, state: 20, carrier: false, address: null };
    const free = await createNetworkApi(fakeNm({ devices: [unplugged, WLAN] }), null, setting(true)).status();
    expect(free.wired.connected).toBe(false);
    expect(free.wifi.held).toBe(false);
  });

  it("lists at most 30 networks, the strongest", async () => {
    const aps = Array.from({ length: 80 }, (_, i) => ap(`n${i}`, i));
    const s = await createNetworkApi(fakeNm({ aps }), null, setting(false)).status();
    expect(s.networks).toHaveLength(30);
    expect(s.networks[0]!.ssid).toBe("n79");
  });

  it("is held only while the radio really is off (review 4: a Pi with no dispatcher yet)", async () => {
    const s = await createNetworkApi(fakeNm({ wireless: true }), null, setting(true)).status();
    expect(s.wifi.held).toBe(false);
    const nm = fakeNm({ wireless: true });
    expect(await createNetworkApi(nm, null, setting(true)).setWifi(false)).toEqual({ ok: true });
  });

  it("a setting it cannot save says so in plain words, and leaves the radio alone", async () => {
    const nm = fakeNm();
    const broken = { get: () => true, set: async () => { throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" }); } };
    const r = await createNetworkApi(nm, null, broken).setOffWhenCabled(false);
    expect(r).toEqual({ ok: false, error: "Shelf couldn't save that setting on this Pi — run scripts/install.sh on it" });
    expect(nm.calls).toEqual([]);
  });

  it("works without a Wi-Fi device or a cable", async () => {
    const s = await createNetworkApi(fakeNm({ devices: [] }), null, setting()).status();
    expect(s.wired.present).toBe(false);
    expect(s.wifi.present).toBe(false);
    expect(s.networks).toEqual([]);
  });

  it("without NetworkManager says so, and every Wi-Fi action is not available", async () => {
    const api = createNetworkApi(null, null, setting());
    expect((await api.status()).nm).toBe(false);
    for (const r of [await api.scan(), await api.setWifi(true), await api.join("x"), await api.forget("x"), await api.setOffWhenCabled(false)]) {
      expect(r).toEqual({ ok: false, error: NOT_AVAILABLE });
    }
  });

  it("NetworkManager failing is not available, not a crash", async () => {
    const nm = fakeNm();
    nm.devices = async () => { throw new Error("no bus"); };
    const s = await createNetworkApi(nm, null, setting()).status();
    expect(s.nm).toBe(false);
  });
});

describe("Wi-Fi", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("scans on the Wi-Fi device and reports scanning for the window", async () => {
    vi.useFakeTimers();
    const nm = fakeNm();
    const api = createNetworkApi(nm, null, setting(false), { scanMs: 8000 });
    expect(await api.scan()).toEqual({ ok: true });
    expect(nm.calls).toEqual(["scan /d/wlan0"]);
    expect((await api.status()).scanning).toBe(true);
    vi.advanceTimersByTime(8000);
    expect((await api.status()).scanning).toBe(false);
  });

  it("will not switch Wi-Fi on while it is held off for the cable", async () => {
    const nm = fakeNm({ wireless: false });
    expect(await createNetworkApi(nm, null, setting(true)).setWifi(true)).toEqual({ ok: false, error: HELD });
    expect(nm.calls).toEqual([]);
    expect(await createNetworkApi(nm, null, setting(false)).setWifi(true)).toEqual({ ok: true });
    expect(nm.calls).toEqual(["wireless true"]);
  });

  it("joins a secured network with its password, an open one with none", async () => {
    const nm = fakeNm({ aps: [ap("Home", 40), ap("Home", 80), ap("Cafe", 50, { privacy: false, rsnFlags: 0 })] });
    const api = createNetworkApi(nm, null, setting(false));
    expect(await api.join("Home", "secret")).toEqual({ ok: true });
    expect(await api.join("Cafe")).toEqual({ ok: true });
    expect(nm.calls).toEqual(["add /d/wlan0 /ap/Home/80 Home psk pw", "add /d/wlan0 /ap/Cafe/50 Cafe open nopw"]);
  });

  it("asks for a password a secured network needs, and refuses one it cannot join", async () => {
    const nm = fakeNm({ aps: [ap("Home", 40), ap("Work", 60, { rsnFlags: 0x200 })] });
    const api = createNetworkApi(nm, null, setting(false));
    expect(await api.join("Home")).toEqual({ ok: false, error: "This network needs a password" });
    expect((await api.join("Work", "x")).ok).toBe(false);
    expect((await api.join("Gone", "x"))).toEqual({ ok: false, error: "That network isn't in range" });
    expect(nm.calls).toEqual([]);
  });

  it("a wrong password says so and deletes the profile it made", async () => {
    const nm = fakeNm({ aps: [ap("Home", 40)], outcome: { ok: false, reason: 7 } });
    expect(await createNetworkApi(nm, null, setting(false)).join("Home", "wrong")).toEqual({ ok: false, error: WRONG_PASSWORD });
    expect(nm.calls).toEqual(["add /d/wlan0 /ap/Home/40 Home psk pw", "delete new-uuid"]);
  });

  it("joins a saved network by its profile when no password is given", async () => {
    const nm = fakeNm({ aps: [ap("Home", 40)], saved: [{ uuid: "u1", ssid: "Home" }] });
    expect(await createNetworkApi(nm, null, setting(false)).join("Home")).toEqual({ ok: true });
    expect(nm.calls).toEqual(["activate u1 /d/wlan0"]);
  });

  it("a saved network with a new password replaces the old profile once it joins", async () => {
    const nm = fakeNm({ aps: [ap("Home", 40)], saved: [{ uuid: "u1", ssid: "Home" }] });
    expect(await createNetworkApi(nm, null, setting(false)).join("Home", "new")).toEqual({ ok: true });
    expect(nm.calls).toEqual(["add /d/wlan0 /ap/Home/40 Home psk pw", "delete u1"]);
  });

  it("forgets every profile of a name", async () => {
    const nm = fakeNm({ saved: [{ uuid: "u1", ssid: "Home" }, { uuid: "u2", ssid: "Home" }, { uuid: "u3", ssid: "Cafe" }] });
    const api = createNetworkApi(nm, null, setting(false));
    expect(await api.forget("Home")).toEqual({ ok: true });
    expect(nm.calls).toEqual(["delete u1", "delete u2"]);
    expect(await api.forget("Nope")).toEqual({ ok: false, error: "That network isn't saved" });
  });

  it("holding Wi-Fi off follows the setting at once while cabled", async () => {
    const s = setting(false);
    const nm = fakeNm();
    const api = createNetworkApi(nm, null, s);
    expect(await api.setOffWhenCabled(true)).toEqual({ ok: true });
    expect(s.set).toHaveBeenCalledWith(true);
    expect(nm.calls).toEqual(["wireless false"]);
    expect(await api.setOffWhenCabled(false)).toEqual({ ok: true });
    expect(nm.calls).toEqual(["wireless false", "wireless true"]);
  });

  it("holding Wi-Fi off with the cable out changes only the setting", async () => {
    const nm = fakeNm({ devices: [{ ...ETH, state: 20, carrier: false, address: null }, WLAN] });
    expect(await createNetworkApi(nm, null, setting(false)).setOffWhenCabled(true)).toEqual({ ok: true });
    expect(nm.calls).toEqual([]);
  });

  it("names the guard's words for the server to use", () => {
    expect(CUT_OFF).toBe("This would cut Shelf off the network. Connect the cable first.");
    expect(HELD).toBe("Off while the cable is connected");
  });
});

describe("Tailscale", () => {
  const running: TsStatus = { BackendState: "Running", Self: { TailscaleIPs: ["fd7a:115c::1", "100.101.102.103"] }, CurrentTailnet: { Name: "pi@example.com" } };

  it("is unavailable without tailscaled, and the Wi-Fi half still answers", async () => {
    const s = await createNetworkApi(fakeNm(), null, setting()).status();
    expect(s.tailscale).toEqual({ state: "unavailable", tailnet: null, address: null, loginUrl: null });
    expect(s.nm).toBe(true);
    expect(await createNetworkApi(fakeNm(), null, setting()).tailscale("up")).toEqual({ ok: false, error: NOT_AVAILABLE });
  });

  it("is unavailable when tailscaled does not answer", async () => {
    const s = await createNetworkApi(fakeNm(), fakeTs([new Error("ECONNREFUSED")]), setting()).status();
    expect(s.tailscale.state).toBe("unavailable");
    expect(s.wired.connected).toBe(true);
  });

  it("reports on with its tailnet and 100.x address", async () => {
    const s = await createNetworkApi(null, fakeTs([running]), setting()).status();
    expect(s.tailscale).toEqual({ state: "on", tailnet: "pi@example.com", address: "100.101.102.103", loginUrl: null });
  });

  it("shows a pending sign-in's link", async () => {
    const s = await createNetworkApi(null, fakeTs([{ BackendState: "NeedsLogin", AuthURL: "https://login.tailscale.com/a/abc" }]), setting()).status();
    expect(s.tailscale).toMatchObject({ state: "signed-out", loginUrl: "https://login.tailscale.com/a/abc" });
  });

  it("up, down and sign out reach tailscaled", async () => {
    const ts = fakeTs([running]);
    const api = createNetworkApi(null, ts, setting());
    expect(await api.tailscale("up")).toEqual({ ok: true });
    expect(await api.tailscale("down")).toEqual({ ok: true });
    expect(await api.tailscale("logout")).toEqual({ ok: true });
    expect(ts.calls).toEqual(["running true", "running false", "logout"]);
  });

  it("sign in waits for the link and returns it", async () => {
    const ts = fakeTs([{ BackendState: "NeedsLogin" }, { BackendState: "NeedsLogin" }, { BackendState: "NeedsLogin", AuthURL: "https://login.tailscale.com/a/x" }]);
    const r = await createNetworkApi(null, ts, setting(), { loginWaitMs: 1000, loginPollMs: 1 }).tailscale("login");
    expect(r).toEqual({ ok: true, url: "https://login.tailscale.com/a/x" });
    expect(ts.calls).toEqual(["login"]);
  });

  it("sign in that never yields a link gives up rather than hanging", async () => {
    const ts = fakeTs([{ BackendState: "NeedsLogin" }]);
    const r = await createNetworkApi(null, ts, setting(), { loginWaitMs: 20, loginPollMs: 5 }).tailscale("login");
    expect(r.ok).toBe(false);
  });

  it("a tailscaled refusal comes back as words", async () => {
    const ts = fakeTs([running]);
    ts.setRunning = async () => { throw new Error("Access denied: prefs write access denied"); };
    expect(await createNetworkApi(null, ts, setting()).tailscale("down")).toEqual({ ok: false, error: "Tailscale refused: Access denied: prefs write access denied" });
  });
});
