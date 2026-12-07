import { mkdtemp, rm, writeFile, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { createCatalogStore } from "../catalog/store.js";
import { cutShortFiles, isCutShort, readMp3Promise, refreshCutShort } from "./cutShort.js";

let dir: string; let db: Database;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-cut-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

/** An ID3v2 tag of `body` bytes, as a synchsafe size. */
function id3(body: number): Buffer {
  const b = Buffer.alloc(10 + body);
  b.write("ID3", 0, "latin1"); b[3] = 4;
  b[6] = (body >> 21) & 0x7f; b[7] = (body >> 14) & 0x7f; b[8] = (body >> 7) & 0x7f; b[9] = body & 0x7f;
  return b;
}
/** An MPEG-1 Layer III stereo frame carrying a Xing header that promises `bytes` of audio. */
function xingFrame(bytes: number | null, tag = "Xing"): Buffer {
  const f = Buffer.alloc(417);
  f.writeUInt32BE(0xfffb9064, 0);
  if (bytes !== null) {
    f.write(tag, 36, "latin1");
    f.writeUInt32BE(0x3, 40); // frames and bytes present
    f.writeUInt32BE(8466, 44);
    f.writeUInt32BE(bytes, 48);
  }
  return f;
}
/** A file: a tag, the header frame, then audio up to `have` bytes from the first frame. */
async function mp3(name: string, opts: { tag?: number; promised: number | null; have: number; info?: boolean }): Promise<string> {
  const head = Buffer.concat([id3(opts.tag ?? 2358), xingFrame(opts.promised, opts.info ? "Info" : "Xing")]);
  const audio = Buffer.alloc(Math.max(0, opts.have - 417), 0x55);
  const p = join(dir, name);
  await writeFile(p, Buffer.concat([head, audio]));
  return p;
}

describe("an MP3's promised length", () => {
  it("is read from its Xing header past an ID3 tag", async () => {
    // the shape of 2-12 Feel The Tide (2026-11-17): 4,934,710 bytes promised, 4,128,896 there
    const p = await mp3("a.mp3", { promised: 4_934_710, have: 4_128_896 });
    // `have` is the whole file, tags and all: the file on the NAS is 4,131,264 bytes
    expect(await readMp3Promise(p)).toEqual({ promised: 4_934_710, have: 4_131_264 });
  });

  it("is read from an Info header (a constant bit rate LAME file) too", async () => {
    const p = await mp3("b.mp3", { promised: 9000, have: 9000, info: true });
    expect(await readMp3Promise(p)).toEqual({ promised: 9000, have: 9000 + 2368 });
  });

  it("is whole when a tagger wrote the whole file's size as its byte count", async () => {
    // 02 Same Jeans (Now 66, 2026-11-17): bytes = 5,183,616 = the file, a 62,653-byte tag included
    const p = await mp3("e.mp3", { tag: 62_643, promised: 5_183_616, have: 5_183_616 - 62_653 });
    const r = (await readMp3Promise(p))!;
    expect(r.have).toBe(5_183_616);
    expect(isCutShort(r.promised, r.have)).toBe(false);
  });

  it("is unknown for a file with no header to say it", async () => {
    const p = await mp3("c.mp3", { promised: null, have: 9000 });
    expect(await readMp3Promise(p)).toBeNull();
  });

  it("is unknown for a file that is not an MP3 at all", async () => {
    const p = join(dir, "d.mp3");
    await writeFile(p, Buffer.from("fLaC not an mp3 at all, just bytes".repeat(20)));
    expect(await readMp3Promise(p)).toBeNull();
  });

  it("counts a file as cut short only past a small allowance", () => {
    expect(isCutShort(4_934_710, 4_128_896)).toBe(true);
    expect(isCutShort(4_934_710, 4_934_710)).toBe(false);
    expect(isCutShort(4_934_710, 4_934_710 - 2000)).toBe(false); // a tag or padding counted either way
    expect(isCutShort(4_934_710, 4_934_710 + 128)).toBe(false); // an ID3v1 tag at the end
  });
});

describe("the cut-short sweep", () => {
  function seed(paths: { workId: string; path: string; format?: string; title?: string }[]): void {
    const store = createCatalogStore(db);
    store.upsertAlbum({ workId: "h1:alb", title: "Sigh No More", albumArtist: "Mumford & Sons", year: 2009, mbid: null,
      trackCount: paths.length, durationS: 221 * paths.length, upstreamId: "u1", artHash: null, sourceId: 1, missingSince: null });
    paths.forEach((t, i) => store.upsertTrack({
      workId: t.workId, albumWorkId: "h1:alb", title: t.title ?? `Song ${i}`, artist: "Mumford & Sons", disc: 2, track: i + 1,
      durationS: 221, upstreamId: `t${i}`, mbid: null, path: t.path, format: t.format ?? "mp3", missingSince: null,
    }));
  }

  it("finds the cut-short MP3s and says how much of each plays", async () => {
    const cut = await mp3("cut.mp3", { promised: 1_000_000, have: 840_000 });
    const whole = await mp3("whole.mp3", { promised: 1_000_000, have: 1_000_000 });
    seed([{ workId: "h1:cut", path: cut, title: "Feel The Tide" }, { workId: "h1:whole", path: whole }]);
    await refreshCutShort(db);
    expect(cutShortFiles(db)).toEqual([
      { workId: "h1:cut", title: "Feel The Tide", artist: "Mumford & Sons", path: cut, durationS: 221, playsS: Math.round(221 * 0.84) },
    ]);
  });

  it("reads a file again only when it has changed, and forgets one mended", async () => {
    const p = await mp3("cut.mp3", { promised: 1_000_000, have: 840_000 });
    seed([{ workId: "h1:cut", path: p }]);
    await refreshCutShort(db);
    expect(cutShortFiles(db)).toHaveLength(1);
    // a fresh copy put in its place
    await mp3("cut.mp3", { promised: 1_000_000, have: 1_000_000 });
    await utimes(p, new Date(), new Date(Date.now() + 5000));
    const read = await refreshCutShort(db);
    expect(read).toBe(1);
    expect(cutShortFiles(db)).toEqual([]);
    expect(await refreshCutShort(db)).toBe(0); // unchanged: not read again
  });

  it("leaves other formats and files it cannot reach alone", async () => {
    seed([{ workId: "h1:flac", path: join(dir, "x.flac"), format: "flac" }, { workId: "h1:gone", path: join(dir, "gone.mp3") }]);
    expect(await refreshCutShort(db)).toBe(0);
    expect(cutShortFiles(db)).toEqual([]);
  });
});
