/** A NetworkManager device, as much as Settings needs. */
export interface RawDevice {
  path: string;
  iface: string;
  kind: "ethernet" | "wifi" | "other";
  /** NM_DEVICE_STATE: 100 is activated (up, with an address). */
  state: number;
  /** An ethernet device's carrier (a cable with a link at the far end); null for others. */
  carrier: boolean | null;
  /** Its IPv4 address while it has one. */
  address: string | null;
  /** A Wi-Fi device's network now, by name. */
  ssid: string | null;
  /** A Wi-Fi device's signal to that network, 0-100. */
  strength: number | null;
}

/** An access point a Wi-Fi device can see. */
export interface RawAp {
  path: string;
  ssid: string;
  /** 0-100. */
  strength: number;
  /** NM_802_11_AP_FLAGS_PRIVACY: some kind of security. */
  privacy: boolean;
  wpaFlags: number;
  rsnFlags: number;
}

/** A saved Wi-Fi connection (a NetworkManager profile). */
export interface Saved { uuid: string; ssid: string }

/** How an activation ended: up, or NetworkManager's reason (NM_DEVICE_STATE_REASON_*). */
export type JoinOutcome = { ok: true } | { ok: false; reason: number };

export type Security = "open" | "psk" | "sae" | "unsupported";

/** What the D-Bus layer must provide. Implemented by dbus.ts; faked in tests. */
export interface Nm {
  devices(): Promise<RawDevice[]>;
  wirelessEnabled(): Promise<boolean>;
  setWirelessEnabled(on: boolean): Promise<void>;
  requestScan(device: string): Promise<void>;
  accessPoints(device: string): Promise<RawAp[]>;
  saved(): Promise<Saved[]>;
  /** Make a profile for `ssid` and bring it up; the profile's uuid and how it went. */
  addAndActivate(device: string, ap: string, ssid: string, security: Exclude<Security, "unsupported">, password: string | null): Promise<{ uuid: string; outcome: JoinOutcome }>;
  /** Bring a saved profile up on `device`. */
  activate(uuid: string, device: string): Promise<JoinOutcome>;
  deleteConnection(uuid: string): Promise<void>;
}

/** tailscaled's LocalAPI status, the fields used. */
export interface TsStatus {
  BackendState: string;
  AuthURL?: string;
  Self?: { TailscaleIPs?: string[] | null } | null;
  CurrentTailnet?: { Name?: string } | null;
}

/** What the LocalAPI layer must provide. Implemented by localapi.ts; faked in tests. */
export interface Tailscaled {
  status(): Promise<TsStatus>;
  /** `tailscale up` / `down`: WantRunning. Down keeps the sign-in. */
  setRunning(on: boolean): Promise<void>;
  /** Start an interactive login; its URL then shows in the status's AuthURL. */
  loginInteractive(): Promise<void>;
  logout(): Promise<void>;
}

export type Result = { ok: true; url?: string } | { ok: false; error: string };

export type TsState = "on" | "off" | "signed-out" | "starting" | "unavailable";

export interface Network { ssid: string; signal: number; bars: number; secure: boolean; connected: boolean; saved: boolean }

export interface NetStatus {
  /** NetworkManager answered. */
  nm: boolean;
  wired: { present: boolean; connected: boolean; address: string | null };
  wifi: { present: boolean; enabled: boolean; held: boolean; ssid: string | null; signal: number | null; address: string | null };
  offWhenCabled: boolean;
  scanning: boolean;
  networks: Network[];
  tailscale: { state: TsState; tailnet: string | null; address: string | null; loginUrl: string | null };
}
