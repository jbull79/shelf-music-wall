// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PlayerState } from "./api.js";
import { NowPlayingScreen } from "./NowPlayingScreen.js";

const state = (over: Partial<PlayerState> = {}): PlayerState => ({
  status: "playing", positionS: 65, index: 0, sink: "Echo", liveTitle: null, liveArt: null,
  volume: 0.5, audioOutput: "ok", lastError: null, queue: [],
  current: { workId: "h1:t", title: "Airbag", artist: "Radiohead", album: "OK Computer", durationS: 284, streamPath: "/x" },
  ...over,
});
const mount = (player: PlayerState) => render(
  <NowPlayingScreen player={player} receivedAt={Date.now()} api={{} as never} act={vi.fn() as never} onOutput={() => {}} />);

afterEach(cleanup);

describe("remote NowPlayingScreen volume", () => {
  it("is a live slider by default", () => {
    mount(state());
    expect((screen.getByTestId("remote-volume") as HTMLInputElement).disabled).toBe(false);
    expect(screen.queryByTestId("remote-volume-note")).toBeNull();
  });

  it("is disabled, with a note, when the speaker sets its own volume", () => {
    mount(state({ volumeFixed: true }));
    const bar = screen.getByTestId("remote-volume") as HTMLInputElement;
    expect(bar.disabled).toBe(true);
    expect(bar.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByTestId("remote-volume-note").textContent).toBe("Volume is set on the speaker");
  });
});

describe("remote NowPlayingScreen output", () => {
  it("calls the shelf's own output the shelf, never this screen", () => {
    // the server names it "This screen" (2026-10-27), which on a phone would read as the phone
    mount(state({ sink: "This screen" }));
    expect(screen.getByTestId("remote-output").textContent).toBe("Output: The shelf");
  });

  it("names any other output as the server does", () => {
    mount(state({ sink: "Kitchen" }));
    expect(screen.getByTestId("remote-output").textContent).toBe("Output: Kitchen");
  });
});

describe("remote NowPlayingScreen shuffle, repeat and the speaker's limit", () => {
  const withApi = (player: PlayerState) => {
    const api = { setShuffle: vi.fn(async () => ({})), setRepeat: vi.fn(async () => ({})), setVolume: vi.fn(async () => ({})) };
    render(<NowPlayingScreen player={player} receivedAt={Date.now()} api={api as never} act={(async (p: Promise<unknown>) => { await p; }) as never} onOutput={() => {}} />);
    return api;
  };

  it("shuffle shows its state and switches it", () => {
    const api = withApi(state({ shuffle: true }));
    const b = screen.getByTestId("remote-shuffle");
    expect(b.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(b);
    expect(api.setShuffle).toHaveBeenCalledWith(false);
  });

  it("repeat goes off, all, one, off", () => {
    const api = withApi(state({ repeat: "all" }));
    const b = screen.getByTestId("remote-repeat");
    expect(b.getAttribute("aria-label")).toBe("Repeat all");
    fireEvent.click(b);
    expect(api.setRepeat).toHaveBeenCalledWith("one");
  });

  it("holds the volume to the speaker's loudest level, and says so", () => {
    const api = withApi(state({ volumeMax: 0.6 }));
    expect(screen.getByTestId("remote-volume-max").textContent).toBe("Loudest here: 60 %");
    const bar = screen.getByTestId("remote-volume");
    fireEvent.change(bar, { target: { value: "1" } });
    fireEvent.pointerUp(bar, { target: { value: "1" } });
    expect(api.setVolume).toHaveBeenLastCalledWith(0.6);
  });

  it("says nothing of a limit when there is none, and hides the modes for a station", () => {
    withApi(state({ volumeMax: 1, current: { workId: "station:1", title: "R", artist: "", album: "", durationS: null, live: true, streamPath: "/s" } }));
    expect(screen.queryByTestId("remote-volume-max")).toBeNull();
    expect(screen.queryByTestId("remote-shuffle")).toBeNull();
  });
});
