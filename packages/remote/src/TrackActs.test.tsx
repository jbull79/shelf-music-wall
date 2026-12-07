// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StationRow, TrackActs } from "./Browse.js";
import type { RemoteApi } from "./remoteApi.js";

afterEach(cleanup);

// A tap whose result doesn't show on the screen you are on says so (2026-10-11).
describe("taps that change nothing on screen say what they did", () => {
  const api = { enqueue: vi.fn(async () => ({})), playStation: vi.fn(async () => ({})) } as unknown as RemoteApi;

  it("play next and add to end name the track", () => {
    const act = vi.fn(async (_p: Promise<unknown>, _done?: string) => {});
    render(<TrackActs workId="t1" kind="track" title="Dreams" act={act} api={api} />);
    fireEvent.click(screen.getByLabelText("Play next"));
    fireEvent.click(screen.getByLabelText("Add to end"));
    expect(act.mock.calls.map((c) => c[1])).toEqual(["Next up: Dreams", "Added to the queue: Dreams"]);
  });

  it("a station says it is playing", () => {
    const act = vi.fn(async (_p: Promise<unknown>, _done?: string) => {});
    render(<ul><StationRow s={{ id: 7, name: "Radio X", artHash: null, genre: null, unplayableReason: null } as never} act={act} api={api} /></ul>);
    fireEvent.click(screen.getByText("Radio X"));
    expect(act.mock.calls[0]![1]).toBe("Playing Radio X");
  });
});
