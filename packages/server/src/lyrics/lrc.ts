/** A lyric line: `t` is when it starts, in seconds, or null for words with no timing. */
export interface LyricLine { t: number | null; text: string }
export interface Lyrics { synced: boolean; lines: LyricLine[] }

const STAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const TAG = /^\[[a-z#]+:.*\]$/i;   // [ar:...], [offset:...] and friends

/**
 * Reads LRC ("[01:23.45] a line") or plain text. A line may carry several stamps (a repeated
 * chorus); each becomes its own line. Timed lines are sorted, and blank timed lines are kept --
 * they are the gaps in the singing. With no stamps at all, it is plain text.
 */
export function parseLrc(text: string): Lyrics {
  let offsetS = 0;
  const timed: LyricLine[] = [];
  const plain: LyricLine[] = [];
  for (const raw of text.replace(/\r/g, "").split("\n")) {
    const line = raw.trim();
    const offset = /^\[offset:\s*([+-]?\d+)\]$/i.exec(line);
    if (offset) { offsetS = Number(offset[1]) / 1000; continue; }
    const stamps = [...line.matchAll(STAMP)];
    if (stamps.length === 0) {
      if (!TAG.test(line)) plain.push({ t: null, text: line });
      continue;
    }
    const words = line.replace(STAMP, "").trim();
    for (const m of stamps) {
      const frac = m[3] ? Number(m[3]) / 10 ** m[3].length : 0;
      timed.push({ t: Math.max(0, Number(m[1]) * 60 + Number(m[2]) + frac - offsetS), text: words });
    }
  }
  if (timed.length > 0) {
    timed.sort((a, b) => (a.t ?? 0) - (b.t ?? 0));
    return { synced: true, lines: timed };
  }
  // Trim blank lines off the ends of plain text; keep the ones between verses.
  while (plain.length && plain[0]!.text === "") plain.shift();
  while (plain.length && plain.at(-1)!.text === "") plain.pop();
  return { synced: false, lines: plain };
}

/** Whether there are any actual words, timed or not. */
export const hasWords = (l: Lyrics | null): l is Lyrics => !!l && l.lines.some((x) => x.text !== "");
