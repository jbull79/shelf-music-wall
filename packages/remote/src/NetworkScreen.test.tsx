// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { barsOf, barsText, HELD, TS_WARN, UNAVAILABLE, type NetStatus } from "./network.js";
import { NetworkScreen } from "./NetworkScreen.js";
import { RequestFailed, type RemoteApi } from "./remoteApi.js";

const base = (): Extract<NetStatus, { available: true }> => ({
  available: true, nm: true,
  wired: { present: true, connected: true, address: "192.168.1.217" },
  wifi: { present: true, enabled: true, held: false, ssid: "Home Wi-Fi", signal: 70, address: "192.168.1.218" },
  offWhenCabled: false, scanning: false,
  networks: [
    { ssid: "Home Wi-Fi", signal: 70, bars: 3, secure: true, connected: true, saved: true },
    { ssid: "Neighbour", signal: 80, bars: 4, secure: true, connected: false, saved: false },
    { ssid: "Cafe", signal: 40, bars: 2, secure: false, connected: false, saved: false },
  ],
  tailscale: { state: "on", tailnet: "pi@example.com", address: "100.101.102.103", loginUrl: null },
});

function fakeApi(status: NetStatus, over: Partial<RemoteApi> = {}) {
  const ok = vi.fn(async () => ({ ok: true as const }));
  return {
    network: vi.fn(async () => status), networkScan: ok, setWifi: vi.fn(async () => ({ ok: true as const })),
    joinWifi: vi.fn(async () => ({ ok: true as const })), forgetWifi: vi.fn(async () => ({ ok: true as const })),
    setOffWhenCabled: vi.fn(async () => ({ ok: true as const })), tailscale: vi.fn(async () => ({ ok: true as const })),
    ...over,
  } as unknown as RemoteApi & Record<string, ReturnType<typeof vi.fn>>;
}

const mount = async (api: RemoteApi) => {
  render(<NetworkScreen api={api} />);
  await screen.findByTestId("net-ts-state");
};

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("the phone's Network screen", () => {
  it("shows the connection now and the networks with bars", async () => {
    await mount(fakeApi(base()));
    expect(screen.getByTestId("net-cable").textContent).toBe("Cable: connected · 192.168.1.217");
    expect(screen.getByTestId("net-wifi-now").textContent).toBe("Wi-Fi: Home Wi-Fi · ▂▄▆▁ · 192.168.1.218");
    expect(screen.getByTestId("net-row-Neighbour").textContent).toContain("▂▄▆█");
    expect(screen.getByTestId("net-row-Home Wi-Fi").textContent).toContain("Connected");
    expect(screen.getByTestId("net-ts-state").textContent).toBe("On · pi@example.com · 100.101.102.103");
  });

  it("held off for the cable: the switch is off and disabled, and there is no Search", async () => {
    const s = base(); s.wifi = { ...s.wifi, enabled: false, held: true, ssid: null }; s.offWhenCabled = true;
    await mount(fakeApi(s));
    const sw = screen.getByTestId("net-wifi-switch") as HTMLInputElement;
    expect(sw.checked).toBe(false);
    expect(sw.disabled).toBe(true);
    expect(screen.getByTestId("net-held").textContent).toBe(HELD);
    expect(screen.queryByTestId("net-scan")).toBeNull();
    expect((screen.getByTestId("net-hold-switch") as HTMLInputElement).checked).toBe(true);
  });

  it("asks a secured network's password and joins with it; a wrong one keeps the field", async () => {
    const api = fakeApi(base(), { joinWifi: vi.fn(async () => { throw new RequestFailed(409, "Wrong password"); }) as never });
    await mount(api);
    fireEvent.click(screen.getByTestId("net-join-Neighbour"));
    const field = screen.getByTestId("net-password") as HTMLInputElement;
    expect(field.type).toBe("password");
    fireEvent.change(field, { target: { value: "wrong" } });
    await act(async () => { fireEvent.click(screen.getByTestId("net-join-go")); });
    expect(api.joinWifi).toHaveBeenCalledWith("Neighbour", "wrong");
    expect((await screen.findByTestId("net-error")).textContent).toBe("Wrong password");
    expect((screen.getByTestId("net-password") as HTMLInputElement).value).toBe("wrong");
  });

  it("joins an open network at once", async () => {
    const api = fakeApi(base());
    await mount(api);
    await act(async () => { fireEvent.click(screen.getByTestId("net-join-Cafe")); });
    expect(api.joinWifi).toHaveBeenCalledWith("Cafe");
  });

  it("Tailscale off and sign out ask first, saying what they stop, and do nothing on cancel", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const api = fakeApi(base());
    await mount(api);
    await act(async () => { fireEvent.click(screen.getByTestId("net-ts-logout")); });
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining(TS_WARN));
    expect(api.tailscale).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await act(async () => { fireEvent.click(screen.getByTestId("net-ts-switch")); });
    expect(api.tailscale).toHaveBeenCalledWith("down");
  });

  it("sign in shows its link to tap", async () => {
    const s = base(); s.tailscale = { state: "signed-out", tailnet: null, address: null, loginUrl: null };
    const api = fakeApi(s, { tailscale: vi.fn(async () => ({ ok: true, url: "https://login.tailscale.com/a/abc" })) as never });
    await mount(api);
    await act(async () => { fireEvent.click(screen.getByTestId("net-ts-login")); });
    const link = await screen.findByTestId("net-ts-link");
    expect(link.getAttribute("href")).toBe("https://login.tailscale.com/a/abc");
  });

  it("says what is not on this machine", async () => {
    render(<NetworkScreen api={fakeApi({ available: false, error: UNAVAILABLE })} />);
    expect((await screen.findByTestId("net-unavailable")).textContent).toBe(UNAVAILABLE);
    cleanup();
    const s = base(); s.nm = false; s.tailscale = { state: "unavailable", tailnet: null, address: null, loginUrl: null };
    await mount(fakeApi(s));
    expect(screen.getByTestId("net-wifi-now").textContent).toBe(`Wi-Fi: ${UNAVAILABLE}`);
    expect(screen.getByTestId("net-ts-state").textContent).toBe(UNAVAILABLE);
  });

  it("a refused change says why", async () => {
    const api = fakeApi(base(), { setWifi: vi.fn(async () => { throw new RequestFailed(409, "This would cut Shelf off the network. Connect the cable first."); }) as never });
    await mount(api);
    await act(async () => { fireEvent.click(screen.getByTestId("net-wifi-switch")); });
    await waitFor(() => expect(screen.getByTestId("net-error").textContent).toMatch(/cut Shelf off/));
  });
});

describe("bars", () => {
  it("count as the helper does and draw as the wall does", () => {
    expect([80, 60, 40, 20, 5].map(barsOf)).toEqual([4, 3, 2, 1, 0]);
    expect(barsText(2)).toBe("▂▄▁▁");
  });
});
