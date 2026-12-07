import type { NetStatus, Network, Nm, RawAp, RawDevice, Result, Security, Tailscaled, TsState, TsStatus } from "./types.js";

export const NOT_AVAILABLE = "Not available on this machine";
export const WRONG_PASSWORD = "Wrong password";
/** The Wi-Fi switch while the dispatcher holds it off (spec goal 4). */
export const HELD = "Off while the cable is connected";
/** The guard the server applies before Wi-Fi off or forgetting the network in use (spec goal 7). */
export const CUT_OFF = "This would cut Shelf off the network. Connect the cable first.";
const SAVE_FAILED = "Shelf couldn't save that setting on this Pi — run scripts/install.sh on it";
const NOT_IN_RANGE = "That network isn't in range";
const NEEDS_PASSWORD = "This network needs a password";
const UNSUPPORTED = "Shelf can't join this kind of network";
const TRY_AGAIN = "Couldn't join that network — try again";

/** The most networks a status lists (the server and the wall cap it again). */
export const MAX_NETWORKS = 30;

/** NM_DEVICE_STATE_ACTIVATED. */
const ACTIVATED = 100;

/** Signal (0-100) as bars, 0-4, the thresholds phones use near enough. */
export function bars(strength: number): number {
  return strength >= 75 ? 4 : strength >= 50 ? 3 : strength >= 30 ? 2 : strength >= 10 ? 1 : 0;
}

// NM_802_11_AP_SEC_KEY_MGMT_*
const KEY_PSK = 0x100;
const KEY_SAE = 0x400;

/**
 * What a network asks for. PSK wins where it is offered alongside SAE (WPA2/WPA3 mixed), as it
 * reaches every router; SAE alone is WPA3. 802.1X (enterprise) and WEP are out of scope.
 */
export function security(ap: RawAp): Security {
  if (!ap.privacy && ap.wpaFlags === 0 && ap.rsnFlags === 0) return "open";
  const keys = ap.wpaFlags | ap.rsnFlags;
  if (keys & KEY_PSK) return "psk";
  if (keys & KEY_SAE) return "sae";
  // 802.1X (enterprise), WEP (privacy with no WPA flags at all), or something newer
  return "unsupported";
}

/**
 * A failed activation's reason in plain words. With no secret agent to ask again, a wrong key
 * ends as NO_SECRETS (7), or the supplicant giving up on it (8, 9).
 */
export function joinFailure(reason: number): string {
  return reason === 7 || reason === 8 || reason === 9 ? WRONG_PASSWORD : TRY_AGAIN;
}

/** tailscaled's BackendState as Settings says it. Waiting for an admin's approval reads as starting. */
export function tsState(backend: string): TsState {
  switch (backend) {
    case "Running": return "on";
    case "Stopped": return "off";
    case "Starting": case "NeedsMachineAuth": return "starting";
    default: return "signed-out";
  }
}

export interface NetworkApi {
  status(): Promise<NetStatus>;
  scan(): Promise<Result>;
  setWifi(on: boolean): Promise<Result>;
  join(ssid: string, password?: string): Promise<Result>;
  forget(ssid: string): Promise<Result>;
  setOffWhenCabled(on: boolean): Promise<Result>;
  tailscale(action: "up" | "down" | "login" | "logout"): Promise<Result>;
}

/** The "Wi-Fi off while the cable is connected" setting, kept where the host's dispatcher reads it. */
export interface OffWhenCabled { get(): boolean; set(on: boolean): Promise<void> }

const say = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Everything Settings can ask of the network, over whatever NetworkManager and tailscaled the
 * helper was given (null: not on this machine). Holds no state beyond "a scan is running" and the
 * joins in flight: NetworkManager keeps the profiles, tailscaled its sign-in.
 *
 * The guards that need the cable's state (Wi-Fi off, forgetting the network in use) are the
 * server's: it asks for the status first and refuses before anything reaches here.
 */
export function createNetworkApi(
  nm: Nm | null, ts: Tailscaled | null, setting: OffWhenCabled,
  opts: { scanMs?: number; loginWaitMs?: number; loginPollMs?: number } = {},
): NetworkApi {
  const scanMs = opts.scanMs ?? 8000;
  const loginWaitMs = opts.loginWaitMs ?? 15_000;
  const loginPollMs = opts.loginPollMs ?? 500;
  let scanning = false;
  const inFlight = new Map<string, Promise<Result>>();

  /** A second tap on something already happening joins it. */
  function once(key: string, fn: () => Promise<Result>): Promise<Result> {
    const running = inFlight.get(key);
    if (running) return running;
    const p = fn().finally(() => inFlight.delete(key));
    inFlight.set(key, p);
    return p;
  }

  const wifiDevice = (ds: RawDevice[]): RawDevice | undefined => ds.find((d) => d.kind === "wifi");
  // The first of each kind (spec non-goals: one Wi-Fi adapter, whichever NetworkManager lists first).
  const wiredDevice = (ds: RawDevice[]): RawDevice | undefined => ds.find((d) => d.kind === "ethernet");
  const cabled = (d: RawDevice | undefined): boolean => d?.state === ACTIVATED;

  async function tsStatus(): Promise<NetStatus["tailscale"]> {
    const none = { tailnet: null, address: null, loginUrl: null };
    if (!ts) return { state: "unavailable", ...none };
    let s: TsStatus;
    try { s = await ts.status(); } catch { return { state: "unavailable", ...none }; }
    const state = tsState(s.BackendState);
    return {
      state,
      tailnet: state === "signed-out" ? null : s.CurrentTailnet?.Name ?? null,
      // the IPv4 one: 100.x is what people recognise, and what a NAS's Tailscale address looks like
      address: state === "signed-out" ? null : s.Self?.TailscaleIPs?.find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a)) ?? null,
      loginUrl: s.AuthURL ? s.AuthURL : null,
    };
  }

  async function wifiStatus(): Promise<Omit<NetStatus, "tailscale" | "offWhenCabled" | "scanning">> {
    const empty = {
      nm: false, wired: { present: false, connected: false, address: null },
      wifi: { present: false, enabled: false, held: false, ssid: null, signal: null, address: null }, networks: [],
    };
    if (!nm) return empty;
    try {
      const [devices, enabled, saved] = await Promise.all([nm.devices(), nm.wirelessEnabled(), nm.saved()]);
      const eth = wiredDevice(devices);
      const wlan = wifiDevice(devices);
      const aps = wlan ? await nm.accessPoints(wlan.path) : [];
      const savedNames = new Set(saved.map((s) => s.ssid));
      const live = wlan?.state === ACTIVATED ? wlan.ssid : null;
      const best = new Map<string, RawAp>();
      for (const a of aps) {
        if (a.ssid === "") continue; // a hidden network: out of scope
        const had = best.get(a.ssid);
        if (!had || a.strength > had.strength) best.set(a.ssid, a);
      }
      const networks: Network[] = [...best.values()]
        .sort((a, b) => b.strength - a.strength || a.ssid.localeCompare(b.ssid))
        // The names are whatever is broadcast nearby: a bounded list, strongest first.
        .slice(0, MAX_NETWORKS)
        .map((a) => ({ ssid: a.ssid, signal: a.strength, bars: bars(a.strength), secure: security(a) !== "open", connected: a.ssid === live, saved: savedNames.has(a.ssid) }));
      return {
        nm: true,
        wired: { present: eth !== undefined, connected: cabled(eth), address: cabled(eth) ? eth?.address ?? null : null },
        wifi: {
          // Held: the setting on, the cable in, and the radio really off. Read from the radio, not
          // assumed: a Pi updated without install.sh has no dispatcher, and Wi-Fi stays on there.
          present: wlan !== undefined, enabled, held: setting.get() && cabled(eth) && !enabled,
          ssid: live, signal: live ? wlan?.strength ?? null : null, address: live ? wlan?.address ?? null : null,
        },
        networks,
      };
    } catch (e) {
      console.error(`shelf-network: NetworkManager did not answer: ${say(e)}`);
      return empty;
    }
  }

  const unavailable = (): Promise<Result> => Promise.resolve({ ok: false, error: NOT_AVAILABLE });
  const guarded = (fn: (nm: Nm) => Promise<Result>): Promise<Result> => {
    if (!nm) return unavailable();
    return fn(nm).catch((e: unknown) => ({ ok: false, error: `NetworkManager refused: ${say(e)}` }));
  };

  return {
    async status() {
      const [w, t] = await Promise.all([wifiStatus(), tsStatus()]);
      return { ...w, offWhenCabled: setting.get(), scanning, tailscale: t };
    },

    scan: () => guarded((nm) => once("scan", async () => {
      const wlan = wifiDevice(await nm.devices());
      if (!wlan) return { ok: false, error: "There's no Wi-Fi on this machine" };
      await nm.requestScan(wlan.path);
      scanning = true;
      const t = setTimeout(() => { scanning = false; }, scanMs);
      t.unref?.();
      return { ok: true };
    })),

    setWifi: (on) => guarded(async (nm) => {
      if (on && setting.get() && !(await nm.wirelessEnabled()) && cabled(wiredDevice(await nm.devices()))) return { ok: false, error: HELD };
      await nm.setWirelessEnabled(on);
      return { ok: true };
    }),

    join: (ssid, password) => guarded((nm) => once(`join ${ssid}`, async () => {
      const wlan = wifiDevice(await nm.devices());
      if (!wlan) return { ok: false, error: "There's no Wi-Fi on this machine" };
      const saved = (await nm.saved()).filter((s) => s.ssid === ssid);
      // A saved network, no new password: its own profile, as NetworkManager would on its own.
      if (saved[0] && !password) {
        const r = await nm.activate(saved[0].uuid, wlan.path);
        return r.ok ? { ok: true } : { ok: false, error: joinFailure(r.reason) };
      }
      const ap = (await nm.accessPoints(wlan.path)).filter((a) => a.ssid === ssid).sort((a, b) => b.strength - a.strength)[0];
      if (!ap) return { ok: false, error: NOT_IN_RANGE };
      const sec = security(ap);
      if (sec === "unsupported") return { ok: false, error: UNSUPPORTED };
      if (sec !== "open" && !password) return { ok: false, error: NEEDS_PASSWORD };
      const { uuid, outcome } = await nm.addAndActivate(wlan.path, ap.path, ssid, sec, sec === "open" ? null : password!);
      if (!outcome.ok) {
        // A profile with a wrong key would be retried by NetworkManager for ever: it goes, as nmcli's does.
        await nm.deleteConnection(uuid).catch(() => undefined);
        return { ok: false, error: joinFailure(outcome.reason) };
      }
      // joined with a new password: the old profiles of that name would only compete with it
      for (const s of saved) await nm.deleteConnection(s.uuid).catch(() => undefined);
      return { ok: true };
    })),

    forget: (ssid) => guarded(async (nm) => {
      const saved = (await nm.saved()).filter((s) => s.ssid === ssid);
      if (saved.length === 0) return { ok: false, error: "That network isn't saved" };
      for (const s of saved) await nm.deleteConnection(s.uuid);
      return { ok: true };
    }),

    setOffWhenCabled: (on) => guarded(async (nm) => {
      try { await setting.set(on); } catch {
        // its folder missing or root's: install.sh step 7b has not run on this Pi
        return { ok: false, error: SAVE_FAILED };
      }
      // The dispatcher acts on the next cable change; now is a change too.
      if (cabled(wiredDevice(await nm.devices()))) await nm.setWirelessEnabled(!on);
      return { ok: true };
    }),

    async tailscale(action) {
      if (!ts) return { ok: false, error: NOT_AVAILABLE };
      try {
        switch (action) {
          case "up": await ts.setRunning(true); return { ok: true };
          case "down": await ts.setRunning(false); return { ok: true };
          case "logout": await ts.logout(); return { ok: true };
          case "login": {
            await ts.loginInteractive();
            // the link appears in the status a moment later
            const until = Date.now() + loginWaitMs;
            for (;;) {
              const s = await ts.status();
              if (s.AuthURL) return { ok: true, url: s.AuthURL };
              if (s.BackendState === "Running") return { ok: true };
              if (Date.now() >= until) return { ok: false, error: "Tailscale didn't give a sign-in link — try again" };
              await new Promise((r) => setTimeout(r, loginPollMs));
            }
          }
        }
      } catch (e) {
        return { ok: false, error: `Tailscale refused: ${say(e)}` };
      }
    },
  };
}
