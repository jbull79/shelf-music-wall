/** What `GET /api/network` says (the server's NetStatus, plus whether there is a helper at all). */
export type TsState = "on" | "off" | "signed-out" | "starting" | "unavailable";
export interface WifiNetwork { ssid: string; signal: number; bars: number; secure: boolean; connected: boolean; saved: boolean }
export type NetStatus =
  | { available: false; error?: string }
  | {
    available: true;
    nm: boolean;
    wired: { present: boolean; connected: boolean; address: string | null };
    wifi: { present: boolean; enabled: boolean; held: boolean; ssid: string | null; signal: number | null; address: string | null };
    offWhenCabled: boolean;
    scanning: boolean;
    networks: WifiNetwork[];
    tailscale: { state: TsState; tailnet: string | null; address: string | null; loginUrl: string | null };
  };
export type TsAction = "up" | "down" | "login" | "logout";

export const UNAVAILABLE = "Not available on this machine";
export const HELD = "Off while the cable is connected";
export const HOLD_LABEL = "Turn Wi-Fi off while the cable is connected";
/** What turning Tailscale off, or signing out, also stops (spec goal 7). */
export const TS_WARN = "This also stops reaching Shelf over Tailscale, and the NAS at its Tailscale address.";

/** Bars, filled then low: "▂▄▁▁" is two of four (the wall draws the same). */
export function barsText(bars: number): string {
  return ["▂", "▄", "▆", "█"].map((b, i) => (i < bars ? b : "▁")).join("");
}

/** Signal (0-100) as bars, as the helper counts them. */
export function barsOf(signal: number): number {
  return signal >= 75 ? 4 : signal >= 50 ? 3 : signal >= 30 ? 2 : signal >= 10 ? 1 : 0;
}

/** Tailscale's line: "On · tailnet · 100.x", "Signed out", … */
export function tsLine(t: { state: TsState; tailnet: string | null; address: string | null }): string {
  switch (t.state) {
    case "on": return ["On", t.tailnet, t.address].filter(Boolean).join(" · ");
    case "off": return "Off — signed in, not connected";
    case "starting": return "Starting…";
    case "signed-out": return "Signed out";
    default: return UNAVAILABLE;
  }
}
