import { describe, expect, it } from "vitest";
import { createMusicConnection, sourceForPath } from "./musicConnection.js";
import type { Source } from "../storage/sources.js";

const nas = (state: Source["state"] = "connected") => ({ id: 2, kind: "smb", label: "Nas", path: "/music/nas/2", enabled: true, state } as Source);

describe("createMusicConnection", () => {
  it("a song whose source answers is fine", async () => {
    const c = createMusicConnection({ sourceOf: () => nas(), probe: async () => ({ ok: true }) });
    expect(await c.check("h1:t")).toBeNull();
  });

  it("a song whose source does not answer says which and why", async () => {
    const c = createMusicConnection({ sourceOf: () => nas(), probe: async () => ({ ok: false, error: "no answer in 3 s" }) });
    expect(await c.check("h1:t")).toEqual({ source: "Nas", error: "no answer in 3 s" });
  });

  it("a song with no source (a station, an episode, an unknown id) has nothing to wait for", async () => {
    const c = createMusicConnection({ sourceOf: () => null, probe: async () => ({ ok: false, error: "x" }) });
    expect(await c.check("station:4")).toBeNull();
    expect(c.knownDown("station:4")).toBeNull();
  });

  it("a source the prober already has down is known down without asking", () => {
    let asked = 0;
    const probe = async () => { asked++; return { ok: true }; };
    expect(createMusicConnection({ sourceOf: () => nas("offline"), probe }).knownDown("h1:t")).toEqual({ source: "Nas", error: "offline" });
    expect(createMusicConnection({ sourceOf: () => nas("reconnecting"), probe }).knownDown("h1:t")).toEqual({ source: "Nas", error: "reconnecting" });
    expect(createMusicConnection({ sourceOf: () => nas("connected"), probe }).knownDown("h1:t")).toBeNull();
    // one failed probe is a blip (degraded): the song is tried, not held
    expect(createMusicConnection({ sourceOf: () => nas("degraded"), probe }).knownDown("h1:t")).toBeNull();
    expect(asked).toBe(0);
  });

  it("a song's source is the one whose folder holds its file, the nearest one winning", () => {
    // the catalogue files every song under the local source (/music), whose folder holds the NAS
    // share's too: asked of /music, a hung NAS answered (shelf 2026-10-26)
    const local = { id: 1, kind: "local", label: "Local library", path: "/music", enabled: true, state: "connected" } as Source;
    const share = { id: 2, kind: "smb", label: "Nas", path: "/music/nas/2", enabled: true, state: "connected" } as Source;
    expect(sourceForPath([local, share], "/music/nas/2/Various Artists/The No.1 Movies Album/1-06 Show Me Heaven.m4a")).toBe(share);
    expect(sourceForPath([local, share], "/music/local/Radiohead/In Rainbows/01 Nude.flac")).toBe(local);
    expect(sourceForPath([share, local], "/music/nas/22/x.mp3")).toBe(local); // a folder, not a prefix of a name
    expect(sourceForPath([share], "/elsewhere/x.mp3")).toBeNull();
  });
});
