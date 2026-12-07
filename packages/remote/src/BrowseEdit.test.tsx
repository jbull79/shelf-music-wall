// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AddToPlaylist } from "./AddToPlaylist.js";
import { AlbumView, PlaylistView } from "./Browse.js";

afterEach(cleanup);
const act = (async (p: Promise<unknown>) => { await p; }) as never;

describe("Add to playlist", () => {
  const playlists = [
    { id: 1, name: "Sunday music", itemCount: 20, auto: "sunday" },
    { id: 2, name: "Mix", itemCount: 3, auto: null },
  ];

  it("offers the person's playlists, never Shelf's own, and adds to the one tapped", async () => {
    const api = { playlists: vi.fn(async () => ({ playlists })), addToPlaylist: vi.fn(async () => ({ added: 1 })) };
    const closed = vi.fn();
    render(<AddToPlaylist api={api as never} act={act} item={{ workId: "h1:t", kind: "track", title: "Song" }} onClose={closed} />);
    await screen.findByText("Mix");
    expect(screen.queryByText("Sunday music")).toBeNull();
    fireEvent.click(screen.getByText("Mix"));
    await waitFor(() => expect(api.addToPlaylist).toHaveBeenCalledWith(2, "h1:t", "track"));
    expect(closed).toHaveBeenCalled();
  });

  it("stays open when the add fails, so it can be tried again (review M7)", async () => {
    const api = { playlists: vi.fn(async () => ({ playlists })), addToPlaylist: vi.fn(async () => { throw new Error("no"); }) };
    const closed = vi.fn();
    const quiet = (async (p: Promise<unknown>) => { await p.catch(() => {}); }) as never;
    render(<AddToPlaylist api={api as never} act={quiet} item={{ workId: "h1:t", kind: "track", title: "Song" }} onClose={closed} />);
    fireEvent.click(await screen.findByText("Mix"));
    await waitFor(() => expect(api.addToPlaylist).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(closed).not.toHaveBeenCalled();
  });

  it("makes a new playlist and adds to it", async () => {
    const api = {
      playlists: vi.fn(async () => ({ playlists })),
      createPlaylist: vi.fn(async () => ({ id: 9, name: "Road trip", itemCount: 0 })),
      addToPlaylist: vi.fn(async () => ({ added: 1 })),
    };
    render(<AddToPlaylist api={api as never} act={act} item={{ workId: "h1:a", kind: "album", title: "Album" }} onClose={() => {}} />);
    fireEvent.change(await screen.findByTestId("remote-new-playlist"), { target: { value: "Road trip" } });
    fireEvent.click(screen.getByTestId("remote-new-playlist-add"));
    await waitFor(() => expect(api.addToPlaylist).toHaveBeenCalledWith(9, "h1:a", "album"));
    expect(api.createPlaylist).toHaveBeenCalledWith("Road trip");
  });
});

describe("starring on the phone", () => {
  it("stars the album and a song, and shows what is starred", async () => {
    const detail = {
      album: { workId: "h1:s1", title: "Album", albumArtist: "A", artHash: null },
      tracks: [{ workId: "h1:s1:t1", title: "One", artist: "A", disc: 1, track: 1, durationS: 1, starred: true, missing: false }],
      albumStarred: false, starredCount: 1,
    };
    const api = { album: vi.fn(async () => detail), star: vi.fn(async () => ({ ok: true })) };
    render(<AlbumView workId="h1:s1" api={api as never} act={act} />);
    const albumStar = await screen.findByTestId("remote-album-star");
    expect(albumStar.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(albumStar);
    await waitFor(() => expect(api.star).toHaveBeenCalledWith("h1:s1", "album", true));
    const trackStar = screen.getByTestId("remote-track-star");
    expect(trackStar.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(trackStar);
    await waitFor(() => expect(api.star).toHaveBeenCalledWith("h1:s1:t1", "track", false));
  });
});

describe("a playlist on the phone", () => {
  const items = [{ position: 0, workId: "h1:t", kind: "track", title: "Song", artist: "A", albumWorkId: null, artHash: null, trackCount: null, durationS: 1, missing: false }];

  it("takes a song out, renames and deletes the person's own", async () => {
    const api = {
      playlist: vi.fn(async () => ({ id: 3, name: "Mix", auto: null, items })),
      removeFromPlaylist: vi.fn(async () => ({ ok: true })),
      renamePlaylist: vi.fn(async () => ({ ok: true })),
      deletePlaylist: vi.fn(async () => ({ ok: true })),
    };
    const gone = vi.fn();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<PlaylistView id={3} api={api as never} act={act} onGone={gone} />);
    fireEvent.click(await screen.findByLabelText("Take Song out"));
    await waitFor(() => expect(api.removeFromPlaylist).toHaveBeenCalledWith(3, 0, "h1:t"));
    fireEvent.change(screen.getByTestId("remote-playlist-name"), { target: { value: "Mix 2" } });
    fireEvent.click(screen.getByTestId("remote-playlist-rename"));
    await waitFor(() => expect(api.renamePlaylist).toHaveBeenCalledWith(3, "Mix 2"));
    fireEvent.click(screen.getByTestId("remote-playlist-delete"));
    await waitFor(() => expect(api.deletePlaylist).toHaveBeenCalledWith(3));
    expect(gone).toHaveBeenCalled();
  });

  it("leaves one Shelf fills alone", async () => {
    const api = { playlist: vi.fn(async () => ({ id: 4, name: "Sunday music", auto: "sunday", items })) };
    render(<PlaylistView id={4} api={api as never} act={act} onGone={() => {}} />);
    expect(await screen.findByText("Shelf fills this playlist itself.")).toBeTruthy();
    expect(screen.queryByLabelText("Take Song out")).toBeNull();
    expect(screen.queryByTestId("remote-playlist-delete")).toBeNull();
  });
});
