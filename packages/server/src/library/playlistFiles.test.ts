import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPlaylistWalkGate, findPlaylistFiles, parsePlaylist, PLAYLIST_EXTENSIONS, readPlaylistText, resolveEntry } from "./playlistFiles.js";

const DIR = "/music/Playlists";
const SONGS = [
  "/music/Radiohead/OK Computer/01 Airbag.flac",
  "/music/Blur/Parklife/02 Parklife.flac",
  "/music/Pulp/Different Class/03 Common People.flac",
];
const paths = (p: { entries: { path: string | null }[] }): (string | null)[] => p.entries.map((e) => e.path);

describe("parsePlaylist", () => {
  it("reads an extended m3u with titles", () => {
    const text = [
      "#EXTM3U", "#PLAYLIST:Summer 2000",
      "#EXTINF:287,Radiohead - Airbag", "../Radiohead/OK Computer/01 Airbag.flac",
      "# a comment", "",
      "#EXTINF:183,Blur - Parklife", "/music/Blur/Parklife/02 Parklife.flac",
      "../Pulp/Different Class/03 Common People.flac",
    ].join("\r\n");
    const p = parsePlaylist(`${DIR}/summer.m3u`, text);
    expect(p.name).toBe("Summer 2000");
    expect(p.entries).toEqual([
      { path: SONGS[0], title: "Radiohead - Airbag" },
      { path: SONGS[1], title: "Blur - Parklife" },
      { path: SONGS[2], title: null },
    ]);
    // no #PLAYLIST: the file's name
    expect(parsePlaylist(`${DIR}/Road Trip.m3u`, "a.flac\n").name).toBe("Road Trip");
  });

  it("reads m3u8, pls, xspf, wpl and zpl", () => {
    const rel = SONGS.map((s) => `..${s.slice("/music".length)}`);
    const m3u8 = `\uFEFF#EXTM3U\n${rel.join("\n")}\n`;
    const pls = ["[playlist]", ...rel.flatMap((r, i) => [`File${i + 1}=${r}`, `Title${i + 1}=Song ${i + 1}`]), "NumberOfEntries=3", "Version=2"].join("\n");
    const xspf = `<?xml version="1.0" encoding="UTF-8"?>
<playlist version="1" xmlns="http://xspf.org/ns/0/">
  <title>Mixed &amp; Matched</title>
  <trackList>
    ${SONGS.map((s, i) => `<track><location>file://${s.replace(/ /g, "%20")}</location><title>Song ${i + 1}</title></track>`).join("\n    ")}
  </trackList>
</playlist>`;
    const wpl = `<?wpl version="1.0"?>
<smil><head><title>Windows List</title></head><body><seq>
${rel.map((r) => `<media src="${r.replace(/\//g, "\\")}"/>`).join("\n")}
</seq></body></smil>`;
    const zpl = `<?zpl version="2.0"?>
<smil><head><title>Zune List</title></head><body><seq>
${rel.map((r, i) => `<media src="${r}" trackTitle="Song ${i + 1}" />`).join("\n")}
</seq></body></smil>`;
    expect(paths(parsePlaylist(`${DIR}/a.m3u8`, m3u8))).toEqual(SONGS);
    const p = parsePlaylist(`${DIR}/b.pls`, pls);
    expect(p.entries).toEqual(SONGS.map((s, i) => ({ path: s, title: `Song ${i + 1}` })));
    const x = parsePlaylist(`${DIR}/c.xspf`, xspf);
    expect(x.name).toBe("Mixed & Matched");
    expect(x.entries).toEqual(SONGS.map((s, i) => ({ path: s, title: `Song ${i + 1}` })));
    const w = parsePlaylist(`${DIR}/d.wpl`, wpl);
    expect(w.name).toBe("Windows List");
    expect(paths(w)).toEqual(SONGS);
    const z = parsePlaylist(`${DIR}/e.zpl`, zpl);
    expect(z.name).toBe("Zune List");
    expect(z.entries).toEqual(SONGS.map((s, i) => ({ path: s, title: `Song ${i + 1}` })));
  });
});

describe("resolveEntry", () => {
  it("resolves a path relative to the file", () => {
    expect(resolveEntry(DIR, "../Blur/Parklife/02 Parklife.flac")).toBe(SONGS[1]);
    expect(resolveEntry(DIR, "Song.flac")).toBe("/music/Playlists/Song.flac");
    expect(resolveEntry(DIR, "./sub/../Song.flac")).toBe("/music/Playlists/Song.flac");
    expect(resolveEntry(DIR, "/music/Blur/Parklife/02 Parklife.flac")).toBe(SONGS[1]);
  });

  it("decodes file:// URLs, %20 and backslashes", () => {
    expect(resolveEntry(DIR, "file:///music/Blur/Parklife/02%20Parklife.flac")).toBe(SONGS[1]);
    expect(resolveEntry(DIR, "file://localhost/music/Blur/Parklife/02%20Parklife.flac")).toBe(SONGS[1]);
    expect(resolveEntry(DIR, "..\\Blur\\Parklife\\02 Parklife.flac")).toBe(SONGS[1]);
    expect(resolveEntry(DIR, "../Blur/Parklife/02%20Parklife.flac")).toBe(SONGS[1]);
    // a Windows drive is kept, for matching by the last folder and name
    expect(resolveEntry(DIR, "C:\\Music\\Blur\\Parklife\\02 Parklife.flac")).toBe("C:/Music/Blur/Parklife/02 Parklife.flac");
    expect(resolveEntry(DIR, "file:///C:/Music/Blur/Parklife/02%20Parklife.flac")).toBe("C:/Music/Blur/Parklife/02 Parklife.flac");
    // a name with a % that is not an escape is left as it is
    expect(resolveEntry(DIR, "100% Hits.flac")).toBe("/music/Playlists/100% Hits.flac");
  });
});

describe("findPlaylistFiles", () => {
  let root: string;
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "shelf-playlists-")); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it("finds only the six kinds, under every root", async () => {
    expect(PLAYLIST_EXTENSIONS).toEqual([".m3u", ".m3u8", ".pls", ".xspf", ".wpl", ".zpl"]);
    const a = join(root, "a"); const b = join(root, "b");
    await mkdir(join(a, "Playlists"), { recursive: true });
    await mkdir(join(a, "Band", "Album", "Disc 1"), { recursive: true });
    await mkdir(join(b, "deep", "er"), { recursive: true });
    await mkdir(join(a, "@eaDir"), { recursive: true });
    const files: Record<string, string> = {
      [join(a, "Playlists", "one.m3u")]: "x.flac\n",
      [join(a, "Playlists", "two.M3U8")]: "x.flac\n",
      [join(a, "Band", "Album", "Disc 1", "album.pls")]: "[playlist]\n",
      [join(b, "deep", "er", "three.xspf")]: "<playlist/>",
      [join(b, "four.wpl")]: "<smil/>",
      [join(b, "five.zpl")]: "<smil/>",
      [join(a, "Band", "Album", "Disc 1", "01.flac")]: "audio",
      [join(a, "Band", "Album", "cover.jpg")]: "art",
      [join(a, "Band", "Album", "album.cue")]: "FILE",
      [join(a, "@eaDir", "thumb.m3u")]: "synology's own",
    };
    for (const [p, text] of Object.entries(files)) await writeFile(p, text);
    // a root inside another is walked once
    const found = await findPlaylistFiles([a, b, join(a, "Playlists"), join(root, "gone")]);
    expect(found.map((f) => f.path).sort()).toEqual([
      join(a, "Band", "Album", "Disc 1", "album.pls"), join(a, "Playlists", "one.m3u"), join(a, "Playlists", "two.M3U8"),
      join(b, "deep", "er", "three.xspf"), join(b, "five.zpl"), join(b, "four.wpl"),
    ].sort());
    const one = found.find((f) => f.path.endsWith("one.m3u"))!;
    expect(one.hash).toBe(createHash("sha256").update("x.flac\n").digest("hex"));
    expect(one.mtimeMs).toBeGreaterThan(0);
  });

  it("does not read a file again while its modified time is unchanged (review I4)", async () => {
    const p = join(root, "one.m3u");
    await writeFile(p, "x.flac\n");
    const first = await findPlaylistFiles([root]);
    const known = new Map(first.map((f) => [f.path, { mtimeMs: f.mtimeMs, hash: "remembered" }]));
    expect((await findPlaylistFiles([root], known))[0]!.hash).toBe("remembered");
    known.set(p, { mtimeMs: 1, hash: "stale" });
    expect((await findPlaylistFiles([root], known))[0]!.hash).toBe(createHash("sha256").update("x.flac\n").digest("hex"));
  });

  it("reads a file as UTF-8, or Latin-1 when it is not UTF-8 (an old .m3u)", async () => {
    const utf = join(root, "u.m3u8"); const latin = join(root, "l.m3u");
    await writeFile(utf, "Björk.flac\n", "utf8");
    await writeFile(latin, Buffer.from("Bj\xf6rk.flac\n", "latin1"));
    expect(readPlaylistText(utf)).toBe("Björk.flac\n");
    expect(readPlaylistText(latin)).toBe("Björk.flac\n");
  });
});

describe("when the shares are walked for playlist files (review I4)", () => {
  it("after a sync that changed the library, or the shares read, or an hour on", () => {
    let t = 0;
    const gate = createPlaylistWalkGate(() => t);
    expect(gate("a")).toBe(true);
    expect(gate("a")).toBe(false);
    t = 30 * 60_000;
    expect(gate("a")).toBe(false);
    expect(gate("b")).toBe(true);
    t = 30 * 60_000 + 3_600_000;
    expect(gate("b")).toBe(true);
  });
});
