#!/usr/bin/env python3
"""Build a fixture library from a real music collection.

Takes real metadata and real cover art, but writes two-second silent audio rather than
copying anything. The point is to see how a genuine collection looks on the shelf --
real titles, real artists, real sleeves, real mess -- without duplicating gigabytes of
music or putting a byte of it anywhere near the repository.

The output goes under fixtures/, which is gitignored. Cover art is copyrighted; it must
never be committed.

Usage: sample-real-library.py SOURCE_DIR OUT_DIR [COUNT]
"""

from __future__ import annotations

import json
import random
import re
import shutil
import subprocess
import sys
from pathlib import Path

AUDIO = {".mp3", ".m4a", ".flac", ".wav", ".aac", ".ogg", ".wma"}
IMAGE = {".jpg", ".jpeg", ".png", ".webp"}
MAX_TRACKS = 12          # enough to fill a tracklist without probing whole boxsets
SILENT_SECONDS = 2


def run(args: list[str], **kw) -> subprocess.CompletedProcess:
    return subprocess.run(args, capture_output=True, text=True, **kw)


def probe(path: Path) -> dict:
    """Read tags and duration. Returns {} if the file is unreadable."""
    r = run([
        "ffprobe", "-hide_banner", "-loglevel", "error", "-of", "json",
        "-show_entries", "format=duration:format_tags=title,artist,album,album_artist,date,track,disc",
        str(path),
    ])
    if r.returncode != 0:
        return {}
    try:
        return json.loads(r.stdout).get("format", {})
    except json.JSONDecodeError:
        return {}


def has_embedded_art(path: Path) -> bool:
    r = run([
        "ffprobe", "-hide_banner", "-loglevel", "error", "-select_streams", "v",
        "-show_entries", "stream=codec_name", "-of", "csv=p=0", str(path),
    ])
    return r.returncode == 0 and r.stdout.strip() != ""


def extract_art(track: Path, dest: Path) -> bool:
    r = run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
             "-i", str(track), "-an", "-vcodec", "copy", str(dest)])
    return r.returncode == 0 and dest.exists() and dest.stat().st_size > 1000


def safe(name: str) -> str:
    """Filesystem-safe, and stable: the same input always gives the same folder."""
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", name).strip().rstrip(".")
    return (cleaned or "Unknown")[:80]


def track_number(tags: dict, fallback: int) -> int:
    raw = str(tags.get("track", "")).split("/")[0]
    return int(raw) if raw.isdigit() else fallback


def album_dirs(root: Path, max_depth: int = 3) -> list[Path]:
    """Directories holding at least three audio files. Handles both Album/ and Artist/Album/."""
    found = []
    for path in root.rglob("*"):
        try:
            if len(path.relative_to(root).parts) > max_depth or not path.is_dir():
                continue
            if sum(1 for f in path.iterdir() if f.suffix.lower() in AUDIO) >= 3:
                found.append(path)
        except (OSError, PermissionError):
            continue
    return found


def main() -> int:
    if len(sys.argv) < 3:
        print(__doc__)
        return 2

    source, out = Path(sys.argv[1]), Path(sys.argv[2])
    want = int(sys.argv[3]) if len(sys.argv) > 3 else 120

    print(f"scanning {source} ...", flush=True)
    candidates = album_dirs(source)
    print(f"found {len(candidates)} album folders", flush=True)
    if not candidates:
        return 1

    # Spread the sample across the collection rather than taking the first N alphabetically,
    # so we get a representative mix of formats, tagging quality and art availability.
    random.seed(42)
    chosen = sorted(random.sample(candidates, min(want, len(candidates))))

    out.mkdir(parents=True, exist_ok=True)
    made = with_art = 0

    for i, album_dir in enumerate(chosen, 1):
        tracks = sorted(f for f in album_dir.iterdir() if f.suffix.lower() in AUDIO)[:MAX_TRACKS]
        if not tracks:
            continue

        first = probe(tracks[0])
        tags = first.get("tags", {})
        album = tags.get("album") or album_dir.name
        artist = tags.get("album_artist") or tags.get("artist") or "Unknown Artist"
        year = (tags.get("date") or "")[:4]

        dest = out / safe(artist) / safe(album)
        dest.mkdir(parents=True, exist_ok=True)

        for n, track in enumerate(tracks, 1):
            meta = probe(track)
            t = meta.get("tags", {})
            title = t.get("title") or track.stem
            no = track_number(t, n)
            args = [
                "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                "-f", "lavfi", "-i", f"anullsrc=r=44100:cl=stereo:d={SILENT_SECONDS}",
                "-c:a", "libmp3lame", "-b:a", "128k", "-id3v2_version", "3",
                "-metadata", f"title={title}",
                "-metadata", f"artist={t.get('artist') or artist}",
                "-metadata", f"album={album}",
                "-metadata", f"album_artist={artist}",
                "-metadata", f"track={no}/{len(tracks)}",
            ]
            if year:
                args += ["-metadata", f"date={year}"]
            args.append(str(dest / f"{no:02d} {safe(title)}.mp3"))
            run(args)

        # Real artwork: embedded first, then any image sitting beside the tracks.
        cover = dest / "cover.jpg"
        got = False
        for track in tracks:
            if has_embedded_art(track) and extract_art(track, cover):
                got = True
                break
        if not got:
            for f in album_dir.iterdir():
                if f.suffix.lower() in IMAGE and f.stat().st_size > 1000:
                    shutil.copy2(f, cover)
                    got = True
                    break

        made += 1
        with_art += 1 if got else 0
        if i % 10 == 0 or i == len(chosen):
            print(f"  {i}/{len(chosen)} albums, {with_art} with real art", flush=True)

    print(f"\ndone: {made} albums in {out}, {with_art} with real cover art "
          f"({made - with_art} will fall back to a generated spine)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
