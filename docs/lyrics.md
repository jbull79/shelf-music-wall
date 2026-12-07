# Lyrics (optional feature)

Added 2026-09-28 at the owner's request, **deliberately easy to remove** ("I am not sure I want it").

## What it does

A lyrics button in the playing bar, shown only when the song playing has **timed** lyrics. Tap it
and three lines open above the bar, the current one highlighted, following the music. It stays on
from song to song; tap it again on any song to turn it off (remembered per screen).

Where the lyrics come from, looked up when a song plays (never in bulk):

1. The song's own file, through Navidrome, if its lyrics are timed.
2. Otherwise LRCLIB (lrclib.net: free, no account), accepted only if title and artist match and
   the length is within 2 seconds.
3. Otherwise none. Plain, untimed lyrics are never shown.

Every answer is remembered in the `lyrics` table, including "none", which is asked again after
30 days. A failed lookup (offline) is not remembered.

## Turning it off (no code change)

Add `SHELF_LYRICS=0` to `docker/.env` on the Pi, then `shelf restart`. The route is not
registered, so the wall never shows the button and nothing is looked up.

## Removing it for good

Everything lives in two folders:

- `packages/server/src/lyrics/`
- `packages/wall-rs/src/lyrics.rs` (and its `pub mod lyrics;` in `lib.rs` and its callers)

Delete those, then undo the touch points:

1. The wall's lyrics button and view (search `lyrics` in `packages/wall-rs/src`).
2. `packages/server/src/index.ts`: the `registerLyricsRoutes` import, the `lyrics?` dep, and the
   `if (deps.lyrics) ...` line.
3. `packages/server/src/main.ts`: the two lyrics imports and the `const lyrics = ...` block, and
   `...(lyrics ? { lyrics } : {})` in `buildServer`.
4. `packages/server/src/config.ts`: the `lyrics` field; `docker/compose.yml`: `SHELF_LYRICS`.
5. `packages/server/src/library/types.ts` and `library/navidrome.ts`: the optional `lyrics()`
   method.
6. The `lyrics` table (migration `024_lyrics.sql`) is harmless left in place. To drop it, add a
   new migration `DROP TABLE lyrics;` (never edit or delete an applied migration).
