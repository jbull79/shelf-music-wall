import { useEffect, useMemo, useState, type JSX } from "react";
import { TransportIcon } from "./player/TransportIcon.js";
import type { PlayerState } from "./api.js";
import { mmss } from "./format.js";
import { BROWSER_DESTINATION } from "./player/destinations.js";
import { nowPlayingArt } from "./art.js";
import { displayPosition } from "./live.js";
import type { RemoteApi } from "./remoteApi.js";
import type { Act } from "./RemoteApp.js";
import { throttleLatest } from "./throttle.js";

export function NowPlayingScreen(props: {
  player: PlayerState; receivedAt: number; api: RemoteApi; act: Act; onOutput: () => void;
}): JSX.Element {
  const { player, api, act } = props;
  const [, tick] = useState(0);
  const [scrub, setScrub] = useState<number | null>(null);
  const [level, setLevel] = useState<number | null>(null);

  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(t);
  }, []);

  // Held to the speaker's loudest level (set on the wall): the server would clamp it anyway, but
  // the thumb should not promise a level the speaker will not reach.
  const max = Math.min(1, Math.max(0.1, player.volumeMax ?? 1));
  const volume = useMemo(() => throttleLatest((v: number) => void act(api.setVolume(Math.min(v, max))), 150), [api, act, max]);

  const c = player.current;
  const art = nowPlayingArt(player);
  const duration = c?.durationS ?? null;
  const pos = scrub ?? displayPosition(player, props.receivedAt, Date.now());
  const playing = player.status === "playing";
  const commitSeek = (): void => { if (scrub !== null) { void act(api.seek(scrub)); setScrub(null); } };
  const fixed = player.volumeFixed === true;
  const shownLevel = Math.min(level ?? player.volume, max);
  const repeat = player.repeat ?? "off";
  const nextRepeat = repeat === "off" ? "all" : repeat === "all" ? "one" : "off";
  // A station or an episode has no "next song" to shuffle or repeat (the wall hides them too).
  const modes = c !== null && c.live !== true && c.showId === undefined;
  // "The shelf" for the wall's own output, never "This screen" -- on a phone that would read as
  // the phone, and the phone never decodes. The server calls it "This screen" ("browser" before
  // 2026-10-27).
  const outputLabel = player.sink === "This screen" || player.sink === BROWSER_DESTINATION ? "The shelf" : player.sink;

  return (
    <section className="r-now" data-testid="remote-now">
      {player.audioOutput === "none" ? (
        <button type="button" className="r-warn" data-testid="no-sound" onClick={props.onOutput}>
          The shelf isn't playing sound. Pick a speaker.
        </button>
      ) : null}
      {player.lastError !== null ? (
        <p className="r-warn" data-testid="remote-play-error" role="status">{player.lastError}</p>
      ) : null}
      <div className="r-art">{art ? <img src={art} alt="" /> : null}</div>
      <h1 data-testid="remote-title">{player.liveTitle ?? c?.title ?? "Nothing playing"}</h1>
      <p>{c ? `${c.artist} — ${c.album}` : ""}</p>

      {duration !== null ? (
        <label className="r-seek">
          <input type="range" min={0} max={duration} step={1} value={Math.min(pos, duration)} aria-label="Position"
                 onChange={(e) => setScrub(Number(e.target.value))}
                 onPointerUp={commitSeek} onKeyUp={commitSeek} onTouchEnd={commitSeek} />
          <span>{mmss(pos)}</span><span>-{mmss(Math.max(0, duration - pos))}</span>
        </label>
      ) : null}

      <div className="r-transport">
        <button type="button" aria-label="Previous" onClick={() => void act(api.transport("previous"))}><TransportIcon kind="previous" /></button>
        <button type="button" aria-label={playing ? "Pause" : "Play"} data-testid="remote-playpause"
                onClick={() => void act(api.transport(playing ? "pause" : "resume"))}>{playing ? <TransportIcon kind="pause" /> : <TransportIcon kind="play" />}</button>
        <button type="button" aria-label="Next" onClick={() => void act(api.transport("next"))}><TransportIcon kind="next" /></button>
      </div>

      {modes ? (
        <div className="r-modes">
          <button type="button" data-testid="remote-shuffle" aria-label="Shuffle" aria-pressed={player.shuffle === true}
                  onClick={() => void act(api.setShuffle(player.shuffle !== true))}>⤮ Shuffle</button>
          <button type="button" data-testid="remote-repeat" aria-label={repeat === "off" ? "Repeat off" : repeat === "all" ? "Repeat all" : "Repeat one"}
                  aria-pressed={repeat !== "off"} onClick={() => void act(api.setRepeat(nextRepeat))}>
            {repeat === "one" ? "↻ Repeat one" : "↻ Repeat"}
          </button>
        </div>
      ) : null}

      <label className="r-volume">
        <span aria-hidden>🔈</span>
        <input type="range" min={0} max={1} step={0.01} value={shownLevel} aria-label="Volume" data-testid="remote-volume"
               disabled={fixed} aria-disabled={fixed}
               onChange={(e) => { const v = Number(e.target.value); setLevel(v); volume.push(v); }}
               onPointerUp={(e) => { volume.flush(Number((e.target as HTMLInputElement).value)); setLevel(null); }}
               onTouchEnd={(e) => { volume.flush(Number((e.target as HTMLInputElement).value)); setLevel(null); }} />
        {fixed ? <span className="r-volnote" data-testid="remote-volume-note">Volume is set on the speaker</span> : null}
      </label>
      {!fixed && max < 1 ? <p className="r-volnote" data-testid="remote-volume-max">Loudest here: {Math.round(max * 100)} %</p> : null}

      <button type="button" className="r-output" data-testid="remote-output" onClick={props.onOutput}>Output: {outputLabel}</button>
    </section>
  );
}
