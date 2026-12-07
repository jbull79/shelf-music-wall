import { mkdtemp, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPlaylists } from "../collection/playlists.js";
import { createCatalogStore } from "../catalog/store.js";
import { migrate, openDb, type Database } from "../db/index.js";
import { parsePlaylist } from "./playlistFiles.js";
import { addPlaylist, matchEntries, playlistFileRows, refreshPlaylistFiles, sortFile } from "./playlistOffer.js";

let dir: string; let db: Database;
let store: ReturnType<typeof createCatalogStore>;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-offer-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  store = createCatalogStore(db);
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

/** An album of songs in `folder` (a disc each, when `discs` is given), returning its tracks' ids by title. */
function album(id: string, artist: string, title: string, folder: string, songs: string[], discs?: number[]): Record<string, string> {
  store.upsertAlbum({ workId: id, albumArtist: artist, title, year: 2000, trackCount: songs.length, durationS: 0,
    upstreamId: `u-${id}`, artHash: null, sourceId: 1, missingSince: null });
  const out: Record<string, string> = {};
  songs.forEach((s, i) => {
    const disc = discs?.[i] ?? 1;
    const at = discs ? `${folder}/Disc ${disc}` : folder;
    const workId = `${id}-${i}`;
    store.upsertTrack({ workId, albumWorkId: id, title: s, artist, disc, track: i + 1, durationS: 0,
      upstreamId: `f-${id}-${i}`, missingSince: null, path: `${at}/${String(i + 1).padStart(2, "0")} ${s}.flac` });
    out[s] = workId;
  });
  return out;
}

const OKC = "/music/Radiohead/OK Computer";
const PARK = "/music/Blur/Parklife";
const hash = (s: string): string => createHash("sha256").update(s).digest("hex");

/** Files on the share, by path: refreshed as a sync's check would. */
function refresh(files: Record<string, string>, readRoots = ["/music"]): void {
  refreshPlaylistFiles(db, Object.entries(files).map(([path, text]) => ({ path, hash: hash(text), mtimeMs: 1 })), {
    read: (p) => files[p]!, readRoots,
  });
}
const stateOf = (path: string): string | undefined => playlistFileRows(db).find((r) => r.path === path)?.state;

describe("sorting playlist files", () => {
  beforeEach(() => {
    album("okc", "Radiohead", "OK Computer", OKC, ["Airbag", "Paranoid Android", "Subterranean Homesick Alien"]);
    album("park", "Blur", "Parklife", PARK, ["Girls & Boys", "Tracy Jacks", "Parklife"]);
  });

  it("a ripper's list of the album in its folder is its own, and ignored", () => {
    const text = "#EXTM3U\n01 Airbag.flac\n02 Paranoid Android.flac\n03 Subterranean Homesick Alien.flac\n";
    expect(sortFile(db, { path: `${OKC}/OK Computer.m3u` }, parsePlaylist(`${OKC}/OK Computer.m3u`, text))).toBe("own");
    refresh({ [`${OKC}/OK Computer.m3u`]: text });
    expect(stateOf(`${OKC}/OK Computer.m3u`)).toBe("own");
  });

  it("a list naming only disc 1 of a two-disc album is still its own", () => {
    const folder = "/music/Smashing Pumpkins/Mellon Collie";
    album("mc", "The Smashing Pumpkins", "Mellon Collie", folder, ["Tonight", "Zero", "Thirty-Three", "1979"], [1, 1, 2, 2]);
    const path = `${folder}/Disc 1/disc1.m3u`;
    const text = "01 Tonight.flac\n02 Zero.flac\n";
    expect(sortFile(db, { path }, parsePlaylist(path, text))).toBe("own");
    // and the same list kept in the album's top folder
    const top = `${folder}/disc1.m3u`;
    expect(sortFile(db, { path: top }, parsePlaylist(top, "Disc 1/01 Tonight.flac\nDisc 1/02 Zero.flac\n"))).toBe("own");
  });

  it("a list in an album folder naming songs from elsewhere is a stray", () => {
    const path = `${OKC}/mix.m3u`;
    const text = `01 Airbag.flac\n${PARK}/03 Parklife.flac\n`;
    expect(sortFile(db, { path }, parsePlaylist(path, text))).toBe("stray");
  });

  it("a list in a Playlists folder is a playlist", () => {
    const path = "/music/Playlists/Britpop.m3u";
    const text = `${PARK}/03 Parklife.flac\n${OKC}/01 Airbag.flac\n`;
    expect(sortFile(db, { path }, parsePlaylist(path, text))).toBe("playlist");
    refresh({ [path]: text });
    expect(stateOf(path)).toBe("offered");
  });
});

describe("a share the index has not read yet (review I1)", () => {
  it("its lists wait for the songs, rather than every album's list being offered as a playlist", () => {
    const LIST = "/new/Muse/Absolution/Absolution.m3u";
    refresh({ [LIST]: "01 Intro.flac\n02 Apocalypse Please.flac\n" }, ["/new"]);
    expect(stateOf(LIST)).toBeUndefined();
    album("abs", "Muse", "Absolution", "/new/Muse/Absolution", ["Intro", "Apocalypse Please"]);
    refresh({ [LIST]: "01 Intro.flac\n02 Apocalypse Please.flac\n" }, ["/new"]);
    expect(stateOf(LIST)).toBe("own");
  });
});

describe("matching entries", () => {
  let okc: Record<string, string>;
  beforeEach(() => {
    okc = album("okc", "Radiohead", "OK Computer", OKC, ["Airbag", "Paranoid Android"]);
  });

  it("matches a Windows path by its last folder and name", () => {
    const p = parsePlaylist("/music/Playlists/w.m3u", "C:\\Users\\pi\\Music\\OK Computer\\02 Paranoid Android.flac\nfile:///D:/x/ok%20computer/01%20AIRBAG.FLAC\n");
    expect(matchEntries(db, p.entries)).toEqual([{ workId: okc["Paranoid Android"] }, { workId: okc.Airbag }]);
  });

  it("matches by #EXTINF title when the path is nowhere", () => {
    const p = parsePlaylist("/music/Playlists/t.m3u",
      "#EXTINF:1,Radiohead - Airbag\n/elsewhere/a.mp3\n#EXTINF:1,Paranoid Android\n/elsewhere/b.mp3\n#EXTINF:1,Nobody - Nothing\n/elsewhere/c.mp3\n");
    expect(matchEntries(db, p.entries)).toEqual([{ workId: okc.Airbag }, { workId: okc["Paranoid Android"] }, { workId: null }]);
  });
});

describe("adding playlist files", () => {
  const LIST = "/music/Playlists/Britpop.m3u";
  let okc: Record<string, string>; let park: Record<string, string>;
  beforeEach(() => {
    okc = album("okc", "Radiohead", "OK Computer", OKC, ["Airbag", "Paranoid Android"]);
    park = album("park", "Blur", "Parklife", PARK, ["Girls & Boys", "Parklife"]);
  });
  const items = (id: number) => createPlaylists(db).items(id).map((i) => i.workId);

  it("Add makes a playlist in the file's order with the songs found", () => {
    refresh({ [LIST]: `${PARK}/02 Parklife.flac\n/music/Gone/x.flac\n${OKC}/01 Airbag.flac\n` });
    const id = addPlaylist(db, LIST);
    const pl = createPlaylists(db).get(id)!;
    expect(pl).toMatchObject({ name: "Britpop", auto: null });
    expect(items(id)).toEqual([park.Parklife, okc.Airbag]);
    expect(stateOf(LIST)).toBe("added");
    // a name already taken gets a number
    createPlaylists(db).create("Mix");
    refresh({ [LIST]: `${PARK}/02 Parklife.flac\n`, "/music/Playlists/Mix.m3u": `${OKC}/01 Airbag.flac\n` });
    expect(createPlaylists(db).get(addPlaylist(db, "/music/Playlists/Mix.m3u"))!.name).toBe("Mix (2)");
  });

  it("a changed file, added again, replaces the items and keeps the playlist", () => {
    refresh({ [LIST]: `${PARK}/02 Parklife.flac\n` });
    const id = addPlaylist(db, LIST);
    createPlaylists(db).addItems(id, [{ workId: okc["Paranoid Android"]!, kind: "track" }]);
    refresh({ [LIST]: `${OKC}/01 Airbag.flac\n${PARK}/01 Girls & Boys.flac\n` });
    expect(stateOf(LIST)).toBe("offered");
    // nothing changes until the yes
    expect(items(id)).toEqual([park.Parklife, okc["Paranoid Android"]]);
    expect(addPlaylist(db, LIST)).toBe(id);
    expect(items(id)).toEqual([okc.Airbag, park["Girls & Boys"]]);
    expect(createPlaylists(db).get(id)!.name).toBe("Britpop");
  });

  it("a second Add of an unchanged file changes nothing", () => {
    refresh({ [LIST]: `${PARK}/02 Parklife.flac\n` });
    const id = addPlaylist(db, LIST);
    createPlaylists(db).addItems(id, [{ workId: okc.Airbag!, kind: "track" }]);
    expect(addPlaylist(db, LIST)).toBe(id);
    expect(items(id)).toEqual([park.Parklife, okc.Airbag]);
    expect(createPlaylists(db).list()).toHaveLength(1);
  });

  it("a missing song that turns up is filled in", () => {
    const text = `${PARK}/02 Parklife.flac\n/music/Pulp/Different Class/01 Common People.flac\n${OKC}/01 Airbag.flac\n`;
    refresh({ [LIST]: text });
    const id = addPlaylist(db, LIST);
    expect(items(id)).toEqual([park.Parklife, okc.Airbag]);
    const pulp = album("pulp", "Pulp", "Different Class", "/music/Pulp/Different Class", ["Common People"]);
    refresh({ [LIST]: text });
    expect(items(id)).toEqual([park.Parklife, pulp["Common People"], okc.Airbag]);
    expect(stateOf(LIST)).toBe("added");
  });

  it("a playlist the person has edited is not refilled behind their back (review M2)", () => {
    const text = `${PARK}/02 Parklife.flac\n/music/Pulp/Different Class/01 Common People.flac\n`;
    refresh({ [LIST]: text });
    const id = addPlaylist(db, LIST);
    createPlaylists(db).addItems(id, [{ workId: okc.Airbag!, kind: "track" }]);
    album("pulp", "Pulp", "Different Class", "/music/Pulp/Different Class", ["Common People"]);
    refresh({ [LIST]: text });
    expect(items(id)).toEqual([park.Parklife, okc.Airbag]);
  });

  it("a file that goes leaves its playlist", () => {
    refresh({ [LIST]: `${PARK}/02 Parklife.flac\n` });
    const id = addPlaylist(db, LIST);
    // a share not read this time: its files are not judged gone
    refresh({}, []);
    expect(stateOf(LIST)).toBe("added");
    refresh({});
    expect(stateOf(LIST)).toBeUndefined();
    expect(items(id)).toEqual([park.Parklife]);
  });
});
