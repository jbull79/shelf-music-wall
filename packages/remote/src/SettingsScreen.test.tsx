// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsScreen } from "./SettingsScreen.js";

afterEach(cleanup);
const act = (async (p: Promise<unknown>) => { await p; }) as never;

function mount(over: Record<string, unknown> = {}) {
  const api = {
    bluetooth: vi.fn(async () => ({ available: true, scanning: false, devices: [
      { address: "AA:00:00:00:00:01", name: "Echo", paired: true, connected: true },
      { address: "AA:00:00:00:00:02", name: "Boom", paired: true, connected: false },
      { address: "AA:00:00:00:00:03", name: "New one", paired: false, connected: false },
    ] })),
    btScan: vi.fn(async () => ({ ok: true })),
    bt: vi.fn(async () => ({ ok: true })),
    settings: vi.fn(async () => ({ gapless: "on" })),
    setSetting: vi.fn(async () => ({ ok: true })),
    podcastShows: vi.fn(async () => ({ enabled: false, shows: [] })),
    setPodcastsEnabled: vi.fn(async () => ({})),
    network: vi.fn(() => new Promise(() => {})),
    ...over,
  };
  render(<SettingsScreen api={api as never} act={act} />);
  return api;
}

describe("the phone's Settings", () => {
  it("connects, disconnects, pairs and forgets Bluetooth speakers, and looks for new ones", async () => {
    const api = mount();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(await screen.findByLabelText("Disconnect Echo"));
    await waitFor(() => expect(api.bt).toHaveBeenCalledWith("disconnect", "AA:00:00:00:00:01"));
    fireEvent.click(screen.getByLabelText("Connect Boom"));
    await waitFor(() => expect(api.bt).toHaveBeenCalledWith("connect", "AA:00:00:00:00:02"));
    fireEvent.click(screen.getByLabelText("Pair New one"));
    await waitFor(() => expect(api.bt).toHaveBeenCalledWith("pair", "AA:00:00:00:00:03"));
    fireEvent.click(screen.getByLabelText("Forget Boom"));
    await waitFor(() => expect(api.bt).toHaveBeenCalledWith("forget", "AA:00:00:00:00:02"));
    expect(screen.queryByLabelText("Forget New one")).toBeNull();
    fireEvent.click(screen.getByTestId("remote-bt-scan"));
    await waitFor(() => expect(api.btScan).toHaveBeenCalled());
  });

  it("says so when the shelf has no Bluetooth", async () => {
    mount({ bluetooth: vi.fn(async () => ({ available: false, error: "Bluetooth isn't available", devices: [] })) });
    expect(await screen.findByText("Bluetooth isn't available")).toBeTruthy();
  });

  it("shows the wall's settings as they are, unset ones at their default, and changes them", async () => {
    const api = mount();
    const on = await screen.findByTestId("remote-set-gapless-on");
    expect(on.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("remote-set-album_sort-artist").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("remote-set-clock_format-12"));
    await waitFor(() => expect(api.setSetting).toHaveBeenCalledWith("clock_format", "12"));
    await waitFor(() => expect(screen.getByTestId("remote-set-clock_format-12").getAttribute("aria-pressed")).toBe("true"));
  });

  it("switches podcasts on", async () => {
    const api = mount();
    fireEvent.click(await screen.findByTestId("remote-podcasts-on"));
    await waitFor(() => expect(api.setPodcastsEnabled).toHaveBeenCalledWith(true));
  });
});
