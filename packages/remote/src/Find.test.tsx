// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FindShows, FindStations } from "./Find.js";

afterEach(cleanup);
const act = (async (p: Promise<unknown>) => { await p; }) as never;

describe("finding a station on the phone", () => {
  it("searches the directory and keeps the one tapped", async () => {
    const api = {
      searchStations: vi.fn(async () => ({ stations: [{ ref: "rb:1", name: "Jazz FM", genre: "jazz", countryCode: "GB", available: true }] })),
      keepStation: vi.fn(async () => ({ id: 5 })),
    };
    const kept = vi.fn();
    render(<FindStations api={api as never} act={act} onKept={kept} />);
    fireEvent.change(screen.getByTestId("remote-find-station"), { target: { value: "jazz" } });
    fireEvent.submit(screen.getByTestId("remote-find-station"));
    fireEvent.click(await screen.findByLabelText("Keep Jazz FM"));
    await waitFor(() => expect(api.keepStation).toHaveBeenCalledWith("rb:1"));
    expect(api.searchStations).toHaveBeenCalledWith("jazz");
    expect(kept).toHaveBeenCalled();
  });
});

describe("finding a podcast on the phone", () => {
  it("searches and subscribes", async () => {
    const api = {
      searchPodcasts: vi.fn(async () => ({ results: [{ title: "History Hour", author: "BBC", artworkUrl: null, feedUrl: "https://f/rss", genre: "History" }] })),
      subscribe: vi.fn(async () => ({})),
    };
    const kept = vi.fn();
    render(<FindShows api={api as never} act={act} onKept={kept} />);
    fireEvent.change(screen.getByTestId("remote-find-show"), { target: { value: "history" } });
    fireEvent.submit(screen.getByTestId("remote-find-show"));
    fireEvent.click(await screen.findByLabelText("Subscribe to History Hour"));
    await waitFor(() => expect(api.subscribe).toHaveBeenCalledWith("https://f/rss"));
    expect(kept).toHaveBeenCalled();
  });
});
