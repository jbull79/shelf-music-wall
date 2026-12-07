export interface Config {
  port: number;
  /** The host the kiosk (admin) Fastify instance binds. "127.0.0.1" takes it off the LAN on the
   *  Pi (host networking), leaving only the companion port LAN-facing. Dev defaults to 0.0.0.0. */
  kioskHost: string;
  /** DEV ONLY: pairing routes answer the LAN, not just the wall. See PairingDeps.pairingFromLan. */
  pairingFromLan: boolean;
  /** The companion (paired remote-control) LAN surface's port. Separate from the kiosk port. */
  companionPort: number;
  dbPath: string;
  artCachePath: string;
  navidromeUrl: string;
  navidromeUser: string;
  navidromePassword: string;
  syncIntervalMs: number;
  /** How often to consider triggering a library index scan -- gated on all sources being ready. */
  scanIntervalMs: number;
  /** How often to poll BBC RMS for a manifest station's now-playing, in ms. */
  rmsIntervalMs: number;
  /** The phone remote's build, served by the companion surface. */
  remoteRoot: string;
  /** Sent to MusicBrainz so they can reach whoever runs this client. Required by their rules. */
  /** Where the local source's music is, so it can be probed as well as scanned. */
  musicPath: string;
  artContact: string;
  artMinIntervalMs: number;
  /** The mount sidecar's Unix socket, or null where there is no sidecar. */
  mountSocket: string | null;
  /** The Bluetooth helper's Unix socket; null when there is no helper (dev). */
  bluetoothSocket: string | null;
  /** The network helper's Unix socket (Settings -> Network); null when there is no helper (dev). */
  networkSocket: string | null;
  /**
   * The server shares the host's network (compose.pi.yml), so the interfaces and routes it sees
   * are the machine's own even inside a container: the speakers' address can follow them.
   */
  hostNetwork: boolean;
  nasPath: string;
  /**
   * A sentinel file the host watches to trigger power-off. Empty where the deployment has no
   * host bridge (dev, tests), which hides the wall's power button. On the Pi it lives on the
   * /data volume, which the host sees, so a host path-unit can act on it.
   */
  /**
   * The sentinel the host watches to run an update ("Update now" in Settings). Empty where the
   * deployment has no host watcher, which hides the button. The host's answer is written to
   * update.status in the same directory.
   */
  updateRequestPath: string;
  /** Where the "Restart" sentinel is dropped for the host's shelf-reboot.path. "" = cannot. */
  rebootRequestPath: string;
  /** Where the wall asks the host to turn its display off/on (display-off.request / display-on.request). "" = cannot. */
  displayRequestDir: string;
  /** The optional lyrics feature. On unless SHELF_LYRICS=0 (docs/lyrics.md). */
  lyrics: boolean;
  powerRequestPath: string;
  /** Where the encryption key for stored share passwords lives (a 0600 file, made on first use). */
  secretKeyPath: string;
  /** An override key (64 hex), for a deployment that keeps its key off the data disk. Empty = use the file. */
  secretKey: string;
  /**
   * The floor on the boot warm-up: the shelf is not revealed before this many milliseconds,
   * so the startup screen is always seen and there is always a window for a late sync. 0 in
   * dev and tests -- ready as soon as the real checks settle; the Pi sets it to give the wall
   * a deliberate beat.
   */
  warmupMinMs: number;
  /**
   * The ceiling on the boot warm-up: reveal the shelf even if a check is still hanging, so a
   * Navidrome that is slow to boot or a sync that stalls can never brick the wall on a stale
   * but perfectly usable catalogue.
   */
  warmupMaxMs: number;
  /**
   * The address a Sonos can reach this server on — `http://192.168.1.218:8080`.
   *
   * Empty means "work it out": the first non-internal IPv4 this machine has. Set it where the
   * guess is wrong, which is any deployment with more than one network worth the name. It can
   * never be loopback, because the device fetching it is not this machine.
   */
  mediaBaseUrl: string;
  /**
   * Where the list of this machine's own outputs comes from: "pactl" or "stub".
   *
   * Stub by default, and that is the honest state: the server runs in a container and PipeWire
   * is a user session on the host, so there is no socket between them until it is provisioned.
   * The routing, registry and picker are all real; only the last hop is pretended. Set to
   * "pactl" once the socket is mounted and nothing else changes. "none" (the default) offers no
   * local outputs: nothing can play to one yet, so listing them only puts dead choices in the
   * picker. "stub" is the invented pair, for working on the picker without the hardware.
   */
  audioDevices: "pactl" | "stub" | "none";
  /** The git commit this image was built from, stamped at build time. "dev" when unset. */
  version: string;
}

const MIN_PORT = 1;
const MAX_PORT = 65535;

// A floor low enough that a test can drive a real setInterval without waiting
// forever, but high enough that no misconfiguration (an empty value coercing to 0,
// a stray negative sign) can ever produce setInterval(fn, 0) — a busy loop that
// pins a core and hammers Navidrome. An upper bound guards the opposite typo: a
// value that would leave the mirror stale for an implausible length of time.
const MIN_SYNC_INTERVAL_MS = 1_000;
const MAX_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** A plain base-10 integer only: no leading/trailing whitespace, no hex, no decimal point. */
const PLAIN_INTEGER = /^-?\d+$/;

function num(
  env: Record<string, string | undefined>,
  key: string,
  fallback: number,
  range: { min: number; max: number },
): number {
  const raw = env[key];
  if (raw === undefined) return fallback;
  if (!PLAIN_INTEGER.test(raw)) {
    throw new Error(`${key} must be a plain integer, got "${raw}"`);
  }
  const parsed = Number(raw);
  if (parsed < range.min || parsed > range.max) {
    throw new Error(`${key} must be between ${range.min} and ${range.max}, got "${raw}"`);
  }
  return parsed;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  return {
    port: num(env, "SHELF_PORT", 8080, { min: MIN_PORT, max: MAX_PORT }),
    kioskHost: env.SHELF_KIOSK_HOST ?? "0.0.0.0",
    pairingFromLan: env.SHELF_PAIRING_FROM_LAN === "1",
    companionPort: num(env, "SHELF_COMPANION_PORT", 8081, { min: MIN_PORT, max: MAX_PORT }),
    dbPath: env.SHELF_DB_PATH ?? "/data/shelf.db",
    artCachePath: env.SHELF_ART_PATH ?? "/data/art",
    navidromeUrl: env.NAVIDROME_URL ?? "http://navidrome:4533",
    navidromeUser: env.NAVIDROME_USER ?? "admin",
    navidromePassword: env.NAVIDROME_PASSWORD ?? "",
    syncIntervalMs: num(env, "SHELF_SYNC_INTERVAL_MS", 300_000, {
      min: MIN_SYNC_INTERVAL_MS, max: MAX_SYNC_INTERVAL_MS,
    }),
    // Shelf owns scan timing now (Navidrome's own scheduler is off), and only ever triggers a
    // scan when every source is mounted and non-empty. 15m matches the schedule Navidrome used
    // to run itself, minus the danger of it firing against an empty mount.
    scanIntervalMs: num(env, "SHELF_SCAN_INTERVAL_MS", 900_000, {
      min: MIN_SYNC_INTERVAL_MS, max: MAX_SYNC_INTERVAL_MS,
    }),
    // A now-playing segment changes only per song, so 20s is generous and polite. Only polled
    // while a BBC (manifest) station is actually playing.
    rmsIntervalMs: num(env, "SHELF_RMS_INTERVAL_MS", 20_000, { min: 5_000, max: 300_000 }),
    remoteRoot: env.SHELF_REMOTE_ROOT ?? "/app/packages/remote/dist",
    musicPath: env.SHELF_MUSIC_PATH ?? "/music",
    artContact: env.SHELF_ART_CONTACT ?? "jwbull@gmail.com",
    // Slower than MusicBrainz asks for. Nothing here is urgent, and being a nuisance to a
    // free service to save a few minutes is a bad trade.
    artMinIntervalMs: Number(env.SHELF_ART_INTERVAL_MS ?? 2000),
    /**
     * The privileged mount sidecar's socket, when there is one.
     *
     * Null on the Mac and on any stack without the sidecar, which is what makes
     * `canAddShares` false and the settings panel say shares cannot be added rather than
     * offering a button that cannot work.
     */
    mountSocket: env.SHELF_MOUNT_SOCKET ?? null,
    bluetoothSocket: env.SHELF_BLUETOOTH_SOCKET ?? null,
    networkSocket: env.SHELF_NETWORK_SOCKET ?? null,
    hostNetwork: env.SHELF_HOST_NETWORK === "1",
    /** Where NAS mounts appear to *this* process, which is not where the sidecar makes them. */
    nasPath: env.SHELF_NAS_PATH ?? "/mnt/shelf",
    powerRequestPath: env.SHELF_POWEROFF_PATH ?? "",
    updateRequestPath: env.SHELF_UPDATE_PATH ?? "",
    rebootRequestPath: env.SHELF_REBOOT_PATH ?? "",
    displayRequestDir: env.SHELF_DISPLAY_REQUEST_DIR ?? "",
    lyrics: env.SHELF_LYRICS !== "0",
    // Beside the database on /data by default, so it shares the database's backup boundary but
    // not its file -- a copied database cannot be decrypted without also taking this.
    secretKeyPath: env.SHELF_SECRET_KEY_PATH ?? "/data/secret.key",
    secretKey: env.SHELF_SECRET_KEY ?? "",
    // Default floor 0: dev and tests reveal as soon as the checks settle. The Pi sets a floor.
    // Max is a plain guard against a hung check -- two minutes is far more than a healthy boot.
    warmupMinMs: num(env, "SHELF_WARMUP_MIN_MS", 0, { min: 0, max: 120_000 }),
    warmupMaxMs: num(env, "SHELF_WARMUP_MAX_MS", 45_000, { min: 1_000, max: 300_000 }),
    // Deliberately not defaulted here: the guess needs the port, which is resolved above, and
    // the interface list, which is a runtime fact rather than configuration. See net/mediaBase.
    mediaBaseUrl: env.SHELF_MEDIA_BASE_URL ?? "",
    audioDevices: env.SHELF_AUDIO_DEVICES === "pactl" || env.SHELF_AUDIO_DEVICES === "stub"
      ? env.SHELF_AUDIO_DEVICES : "none",
    version: env.SHELF_VERSION ?? "dev",
  };
}
