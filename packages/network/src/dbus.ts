import dbus from "dbus-next";
import type { JoinOutcome, Nm, RawAp, RawDevice, Saved } from "./types.js";

const NM = "org.freedesktop.NetworkManager";
const NM_PATH = "/org/freedesktop/NetworkManager";
const SETTINGS_PATH = "/org/freedesktop/NetworkManager/Settings";
const DEVICE = `${NM}.Device`;
const WIRED = `${NM}.Device.Wired`;
const WIRELESS = `${NM}.Device.Wireless`;
const AP = `${NM}.AccessPoint`;
const ACTIVE = `${NM}.Connection.Active`;
const PROPS = "org.freedesktop.DBus.Properties";

// NM_DEVICE_TYPE_*
const TYPE_ETHERNET = 1;
const TYPE_WIFI = 2;
// NM_DEVICE_STATE_FAILED, NM_ACTIVE_CONNECTION_STATE_ACTIVATED / _DEACTIVATED
const DEVICE_FAILED = 120;
const AC_ACTIVATED = 2;
const AC_DEACTIVATED = 4;
/** How long a join may take: association, the key exchange and DHCP. */
const JOIN_MS = 45_000;

type Fn = (...args: unknown[]) => Promise<unknown>;
type Settings = Record<string, Record<string, dbus.Variant>>;

const ssidOf = (bytes: unknown): string => (Buffer.isBuffer(bytes) ? bytes : Buffer.from((bytes as number[] | undefined) ?? [])).toString("utf8");

/**
 * NetworkManager on the host's system bus, as uid 1000: reading is open to anyone, and changes
 * are allowed by the polkit rule install.sh puts in place (scripts/shelf-network.polkit.rules).
 * Without that rule every change comes back "not authorized", and Settings shows those words.
 */
export async function createDbusNm(): Promise<Nm> {
  const bus = dbus.systemBus();
  const iface = async (path: string, name: string): Promise<Record<string, Fn>> =>
    (await bus.getProxyObject(NM, path)).getInterface(name) as unknown as Record<string, Fn>;
  const prop = async <T>(path: string, name: string, key: string): Promise<T> =>
    ((await (await iface(path, PROPS)).Get!(name, key)) as dbus.Variant).value as T;

  const nm = await iface(NM_PATH, NM);
  const settings = await iface(SETTINGS_PATH, `${NM}.Settings`);
  // Fails here, at start, when NetworkManager is not on this machine: main.ts reads that as "not available".
  await prop<boolean>(NM_PATH, NM, "WirelessEnabled");

  async function address(path: string): Promise<string | null> {
    const ip4 = await prop<string>(path, DEVICE, "Ip4Config");
    if (!ip4 || ip4 === "/") return null;
    const data = await prop<Record<string, dbus.Variant>[]>(ip4, `${NM}.IP4Config`, "AddressData").catch(() => []);
    return (data[0]?.address?.value as string | undefined) ?? null;
  }

  async function device(path: string): Promise<RawDevice> {
    const [ifaceName, type, state] = await Promise.all([
      prop<string>(path, DEVICE, "Interface"), prop<number>(path, DEVICE, "DeviceType"), prop<number>(path, DEVICE, "State"),
    ]);
    const kind = type === TYPE_ETHERNET ? "ethernet" : type === TYPE_WIFI ? "wifi" : "other";
    let carrier: boolean | null = null;
    let ssid: string | null = null;
    let strength: number | null = null;
    if (kind === "ethernet") carrier = await prop<boolean>(path, WIRED, "Carrier").catch(() => null);
    if (kind === "wifi") {
      const ap = await prop<string>(path, WIRELESS, "ActiveAccessPoint").catch(() => "/");
      if (ap && ap !== "/") {
        ssid = ssidOf(await prop<Buffer>(ap, AP, "Ssid").catch(() => Buffer.alloc(0))) || null;
        strength = await prop<number>(ap, AP, "Strength").catch(() => null);
      }
    }
    return { path, iface: ifaceName, kind, state, carrier, address: kind === "other" ? null : await address(path), ssid, strength };
  }

  async function savedWithPaths(): Promise<(Saved & { path: string })[]> {
    const paths = (await settings.ListConnections!()) as string[];
    const all = await Promise.all(paths.map(async (path) => {
      const s = (await (await iface(path, `${NM}.Settings.Connection`)).GetSettings!()) as Settings;
      if (s.connection?.type?.value !== "802-11-wireless") return null;
      return { path, uuid: String(s.connection.uuid?.value ?? ""), ssid: ssidOf(s["802-11-wireless"]?.ssid?.value) };
    }));
    return all.filter((x): x is Saved & { path: string } => x !== null);
  }

  /**
   * Wait for an activation to land: its active connection reaching ACTIVATED, or the device
   * failing -- whose StateChanged carries the reason (a wrong key is NO_SECRETS). The listener is
   * put on before the activation starts, so a fast failure is not missed.
   */
  function watch(devicePath: string): { result(active: string): Promise<JoinOutcome>; stop(): void } {
    let failed: number | null = null;
    const onState = (next: number, _old: number, reason: number): void => { if (next === DEVICE_FAILED) failed = reason; };
    // ClientInterface is an EventEmitter: NetworkManager's signals arrive as its events
    const dev = bus.getProxyObject(NM, devicePath).then((o) => o.getInterface(DEVICE));
    const ready = dev.then((d) => { d.on("StateChanged", onState); });
    return {
      async result(active) {
        await ready;
        const until = Date.now() + JOIN_MS;
        while (Date.now() < until) {
          if (failed !== null) return { ok: false, reason: failed };
          const state = await prop<number>(active, ACTIVE, "State").catch(() => AC_DEACTIVATED);
          if (state === AC_ACTIVATED) return { ok: true };
          if (state === AC_DEACTIVATED) {
            // gone without a device failure (yet): give the signal a moment to arrive
            await new Promise((r) => setTimeout(r, 1000));
            return { ok: false, reason: failed ?? 0 };
          }
          await new Promise((r) => setTimeout(r, 500));
        }
        return { ok: false, reason: failed ?? 0 };
      },
      stop() { void dev.then((d) => d.off("StateChanged", onState)).catch(() => undefined); },
    };
  }

  return {
    async devices() {
      const paths = (await nm.GetDevices!()) as string[];
      return Promise.all(paths.map(device));
    },
    wirelessEnabled: () => prop<boolean>(NM_PATH, NM, "WirelessEnabled"),
    async setWirelessEnabled(on) { await (await iface(NM_PATH, PROPS)).Set!(NM, "WirelessEnabled", new dbus.Variant("b", on)); },
    async requestScan(path) {
      try { await (await iface(path, WIRELESS)).RequestScan!({}); } catch (e) {
        // A scan asked for straight after another is refused; the list it would make is fresh anyway.
        if (!/not allowed|in progress/i.test(String((e as Error)?.message))) throw e;
      }
    },
    async accessPoints(path) {
      const aps = (await (await iface(path, WIRELESS)).GetAllAccessPoints!()) as string[];
      const read = await Promise.all(aps.map(async (ap): Promise<RawAp | null> => {
        try {
          const [ssid, strength, flags, wpaFlags, rsnFlags] = await Promise.all([
            prop<Buffer>(ap, AP, "Ssid"), prop<number>(ap, AP, "Strength"), prop<number>(ap, AP, "Flags"),
            prop<number>(ap, AP, "WpaFlags"), prop<number>(ap, AP, "RsnFlags"),
          ]);
          return { path: ap, ssid: ssidOf(ssid), strength, privacy: (flags & 1) === 1, wpaFlags, rsnFlags };
        } catch {
          return null; // an access point that went out of range between the list and the read
        }
      }));
      return read.filter((a): a is RawAp => a !== null);
    },
    async saved() { return (await savedWithPaths()).map(({ uuid, ssid }) => ({ uuid, ssid })); },
    async addAndActivate(devicePath, apPath, ssid, security, password) {
      const conn: Record<string, Record<string, dbus.Variant>> = {
        connection: { type: new dbus.Variant("s", "802-11-wireless"), id: new dbus.Variant("s", ssid) },
        "802-11-wireless": { ssid: new dbus.Variant("ay", Buffer.from(ssid, "utf8")), mode: new dbus.Variant("s", "infrastructure") },
      };
      if (security !== "open" && password !== null) {
        conn["802-11-wireless-security"] = {
          "key-mgmt": new dbus.Variant("s", security === "sae" ? "sae" : "wpa-psk"),
          psk: new dbus.Variant("s", password),
        };
      }
      const w = watch(devicePath);
      try {
        const [path, active] = (await nm.AddAndActivateConnection!(conn, devicePath, apPath)) as [string, string];
        const s = (await (await iface(path, `${NM}.Settings.Connection`)).GetSettings!()) as Settings;
        const uuid = String(s.connection?.uuid?.value ?? "");
        return { uuid, outcome: await w.result(active) };
      } finally {
        w.stop();
      }
    },
    async activate(uuid, devicePath) {
      const path = (await settings.GetConnectionByUuid!(uuid)) as string;
      const w = watch(devicePath);
      try {
        const active = (await nm.ActivateConnection!(path, devicePath, "/")) as string;
        return await w.result(active);
      } finally {
        w.stop();
      }
    },
    async deleteConnection(uuid) {
      const path = (await settings.GetConnectionByUuid!(uuid)) as string;
      await (await iface(path, `${NM}.Settings.Connection`)).Delete!();
    },
  };
}
