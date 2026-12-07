import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";

const run = promisify(execFile);

export interface GeneratedTrack { file: string; title: string; no: number }
export interface GeneratedAlbum {
  dir: string; artist: string; album: string; year: number; tracks: GeneratedTrack[];
}

const ARTISTS = ["Ash Vale", "The Mordant", "Kestrel Bay", "Low Winter Sun", "Pallas Hall",
  "Iron & Ivy", "Nightporter", "The Salt Flats", "Verity Grange", "Blue Arcade"];
const NOUNS = ["Harbour", "Static", "Meridian", "Slow Water", "Northern Line", "Glasshouse",
  "Paper Kites", "Long Division", "Winter Palace", "Radio Silence", "Amber Room", "Fathom"];
const WORDS = ["Drift", "Echo", "Signal", "Halogen", "Vermilion", "Tessellate", "Undertow",
  "Bramble", "Cassette", "Ferrous", "Solstice", "Marginalia"];

/** Mulberry32 — small deterministic PRNG so fixtures are reproducible. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function safe(s: string): string {
  return s.replace(/[^a-zA-Z0-9 &'-]/g, "").trim();
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

async function makeCover(path: string, hue: number, title: string): Promise<void> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="hsl(${hue},62%,46%)"/>
      <stop offset="60%" stop-color="hsl(${(hue + 40) % 360},55%,18%)"/>
      <stop offset="100%" stop-color="hsl(${(hue + 90) % 360},48%,62%)"/>
    </linearGradient></defs>
    <rect width="600" height="600" fill="url(#g)"/>
    <circle cx="${140 + (hue % 300)}" cy="300" r="120" fill="rgba(255,255,255,0.10)"/>
    <text x="40" y="540" font-family="Helvetica,Arial" font-size="42" font-weight="bold"
          fill="rgba(255,255,255,0.92)">${escapeXml(title.slice(0, 18))}</text>
  </svg>`;
  await sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toFile(path);
}

async function makeTrack(
  path: string, seconds: number, tags: Record<string, string>,
): Promise<void> {
  const meta = Object.entries(tags).flatMap(([k, v]) => ["-metadata", `${k}=${v}`]);
  await run("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `sine=frequency=220:duration=${seconds}`,
    "-c:a", "libmp3lame", "-b:a", "128k", "-id3v2_version", "3",
    ...meta, path,
  ]);
}

export async function generateLibrary(
  opts: { outDir: string; albums: number; seed?: number },
): Promise<GeneratedAlbum[]> {
  const rand = rng(opts.seed ?? 1);
  const out: GeneratedAlbum[] = [];
  // Tracks how many times each (artist, base album name) pair has been drawn so
  // far, so repeat draws can be disambiguated deterministically without ever
  // reordering or adding to the PRNG draw sequence above.
  const seenAlbumNames = new Map<string, number>();

  for (let i = 0; i < opts.albums; i++) {
    const artist = safe(ARTISTS[Math.floor(rand() * ARTISTS.length)]!);
    const baseAlbum = safe(`${NOUNS[Math.floor(rand() * NOUNS.length)]} ${1 + Math.floor(rand() * 9)}`);
    const year = 1968 + Math.floor(rand() * 57);

    const nameKey = `${artist}::${baseAlbum}`;
    const priorDraws = seenAlbumNames.get(nameKey) ?? 0;
    seenAlbumNames.set(nameKey, priorDraws + 1);
    // First draw keeps the plain name; repeats get a stable, deterministic
    // suffix so every album still gets its own directory on disk.
    const album = priorDraws === 0 ? baseAlbum : `${baseAlbum} - ${priorDraws + 1}`;

    const dir = join(opts.outDir, artist, album);
    await mkdir(dir, { recursive: true });

    const count = 3 + Math.floor(rand() * 8);
    const tracks: GeneratedTrack[] = [];
    for (let n = 1; n <= count; n++) {
      const title = safe(`${WORDS[Math.floor(rand() * WORDS.length)]} ${WORDS[Math.floor(rand() * WORDS.length)]}`);
      const file = join(dir, `${String(n).padStart(2, "0")} ${title}.mp3`);
      await makeTrack(file, 2, {
        title, artist, album, date: String(year),
        track: `${n}/${count}`, album_artist: artist,
      });
      tracks.push({ file, title, no: n });
    }

    await makeCover(join(dir, "cover.jpg"), Math.floor(rand() * 360), album);
    out.push({ dir, artist, album, year, tracks });
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const outDir = process.argv[2] ?? "fixtures/library";
  const albums = Number(process.argv[3] ?? 120);
  const made = await generateLibrary({ outDir, albums, seed: 42 });
  console.log(`generated ${made.length} albums in ${outDir}`);
}
