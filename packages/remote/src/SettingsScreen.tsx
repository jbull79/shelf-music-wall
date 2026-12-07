import { useCallback, useEffect, useState, type JSX } from "react";
import type { BtDevice, BtStatus } from "./api.js";
import { NetworkScreen } from "./NetworkScreen.js";
import type { RemoteApi } from "./remoteApi.js";
import type { Act } from "./RemoteApp.js";
import { worked } from "./worked.js";

/**
 * The wall's settings a person changes day to day, on the phone (the owner 2026-11-02: full control).
 * Values and defaults follow the server's allowlist (server/src/settings/display.ts) and the
 * labels the wall's Settings uses. Storage, updates and the library check stay on the wall.
 */
const ONOFF = [["on", "On"], ["off", "Off"]] as const;
const SETTINGS: { group: string; rows: { key: string; label: string; fallback: string; options: readonly (readonly [string, string])[] }[] }[] = [
  { group: "Playback", rows: [
    { key: "gapless", label: "Gapless", fallback: "off", options: ONOFF },
    { key: "volume_levelling", label: "Volume levelling", fallback: "auto", options: [["auto", "Auto"], ["album", "By album"], ["track", "By song"], ["off", "Off"]] },
  ] },
  { group: "Albums", rows: [
    { key: "album_sort", label: "Order", fallback: "artist", options: [["artist", "Artist A–Z"], ["title", "Title A–Z"], ["genre", "Genre"], ["year-new", "Newest first"], ["year-old", "Oldest first"], ["added", "Recently added"], ["played", "Most played"]] },
    { key: "album_tracks_on_open", label: "Songs show when an album opens", fallback: "on", options: ONOFF },
  ] },
  { group: "Rest and screen", rows: [
    { key: "rest_mode", label: "Rest view", fallback: "off", options: ONOFF },
    { key: "rest_after", label: "Rest after", fallback: "2", options: [["1", "1 min"], ["2", "2 min"], ["5", "5 min"], ["10", "10 min"], ["never", "Never"]] },
    { key: "clock_format", label: "Clock", fallback: "24", options: [["24", "24 hour"], ["12", "12 hour"]] },
    { key: "weather", label: "Weather and air quality", fallback: "on", options: ONOFF },
    { key: "screen_off", label: "Screen off at night and when idle", fallback: "off", options: ONOFF },
    { key: "screen_off_after", label: "Off after (daytime)", fallback: "30", options: [["15", "15 min"], ["30", "30 min"], ["60", "60 min"], ["never", "Never"]] },
  ] },
];

export function SettingsScreen(props: { api: RemoteApi; act: Act }): JSX.Element {
  const { api, act } = props;
  return (
    <div data-testid="remote-settings">
      <Bluetooth api={api} act={act} />
      <WallSettings api={api} act={act} />
      <Podcasts api={api} act={act} />
      <h2 className="r-section">Network</h2>
      <NetworkScreen api={api} />
    </div>
  );
}

function Bluetooth(props: { api: RemoteApi; act: Act }): JSX.Element {
  const { api, act } = props;
  const [bt, setBt] = useState<BtStatus | null>(null);
  const load = useCallback(() => { api.bluetooth().then(setBt).catch(() => setBt({ available: false, error: "Can't reach the shelf", devices: [] })); }, [api]);
  useEffect(() => {
    load();
    const t = setInterval(load, 5000); // pairing and scanning move on by themselves
    return () => clearInterval(t);
  }, [load]);
  const run = async (action: "pair" | "connect" | "disconnect" | "forget", d: BtDevice, done: string): Promise<void> => {
    if (action === "forget" && !window.confirm(`Forget ${d.name}? It will need pairing again.`)) return;
    await act(api.bt(action, d.address), done);
    load();
  };
  return (
    <>
      <h2 className="r-section">Bluetooth speakers</h2>
      {bt === null ? <p className="r-dim">Loading…</p> : !bt.available ? <p className="r-dim">{bt.error ?? "Bluetooth isn't available"}</p> : (
        <>
          <ul className="r-list">
            {bt.devices.map((d) => (
              <li key={d.address} className="r-row">
                <span className="r-main">{d.name}<small>{d.connected ? "Connected" : d.paired ? "Paired" : "Not paired"}</small></span>
                <span className="r-acts">
                  {d.connected ? <button type="button" aria-label={`Disconnect ${d.name}`} onClick={() => void run("disconnect", d, `Disconnected ${d.name}`)}>Disconnect</button>
                    : d.paired ? <button type="button" aria-label={`Connect ${d.name}`} onClick={() => void run("connect", d, `Connected ${d.name}`)}>Connect</button>
                    : <button type="button" aria-label={`Pair ${d.name}`} onClick={() => void run("pair", d, `Paired ${d.name}`)}>Pair</button>}
                  {d.paired ? <button type="button" aria-label={`Forget ${d.name}`} onClick={() => void run("forget", d, `Forgot ${d.name}`)}>✕</button> : null}
                </span>
              </li>
            ))}
          </ul>
          <button type="button" className="r-output" data-testid="remote-bt-scan" disabled={bt.scanning === true}
                  onClick={() => void act(api.btScan(), "Looking for speakers. Put yours in pairing mode.").then(load)}>
            {bt.scanning ? "Looking for speakers…" : "Look for speakers"}
          </button>
        </>
      )}
    </>
  );
}

function WallSettings(props: { api: RemoteApi; act: Act }): JSX.Element {
  const { api, act } = props;
  const [values, setValues] = useState<Record<string, string> | null>(null);
  useEffect(() => { api.settings().then(setValues).catch(() => setValues({})); }, [api]);
  const set = async (key: string, value: string): Promise<void> => {
    if (await worked(act, api.setSetting(key, value))) setValues((v) => ({ ...(v ?? {}), [key]: value }));
  };
  if (values === null) return <p className="r-dim">Loading…</p>;
  return (
    <>
      {SETTINGS.map((g) => (
        <section key={g.group}>
          <h2 className="r-section">{g.group}</h2>
          {g.rows.map((r) => {
            const current = values[r.key] ?? r.fallback;
            return (
              <div key={r.key} className="r-setting">
                <span>{r.label}</span>
                <div className="r-pills">
                  {r.options.map(([v, l]) => (
                    <button key={v} type="button" data-testid={`remote-set-${r.key}-${v}`} aria-pressed={current === v}
                            onClick={() => void set(r.key, v)}>{l}</button>
                  ))}
                </div>
              </div>
            );
          })}
        </section>
      ))}
    </>
  );
}

function Podcasts(props: { api: RemoteApi; act: Act }): JSX.Element {
  const { api, act } = props;
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => { api.podcastShows().then((r) => setOn(r.enabled)).catch(() => setOn(null)); }, [api]);
  const set = async (v: boolean): Promise<void> => {
    if (await worked(act, api.setPodcastsEnabled(v), v ? "Podcasts are on" : "Podcasts are off")) setOn(v);
  };
  return (
    <>
      <h2 className="r-section">Podcasts</h2>
      <div className="r-setting">
        <span>Podcasts on the shelf</span>
        <div className="r-pills">
          <button type="button" data-testid="remote-podcasts-on" aria-pressed={on === true} onClick={() => void set(true)}>On</button>
          <button type="button" data-testid="remote-podcasts-off" aria-pressed={on === false} onClick={() => void set(false)}>Off</button>
        </div>
      </div>
    </>
  );
}
