import dbus from "dbus-next";
import { chooseAdapter, readBus, type AdapterInfo } from "./adapters.js";
import { mayApprove } from "./agentPolicy.js";
import type { Bluez, RawDevice } from "./types.js";

const BLUEZ = "org.bluez";
const ADAPTER = "org.bluez.Adapter1";
const DEVICE = "org.bluez.Device1";
const PROPS = "org.freedesktop.DBus.Properties";
const AGENT_PATH = "/shelf/agent";

/** Addresses (uppercase) the app is pairing right now. The agent approves nothing else. */
const pairing = new Set<string>();

type Managed = Record<string, Record<string, Record<string, dbus.Variant>>>;
const v = <T>(o: Record<string, dbus.Variant> | undefined, k: string): T | null =>
  (o?.[k]?.value as T | undefined) ?? null;

/**
 * BlueZ on the system bus. The adapter is the one chooseAdapter picks -- a USB dongle if one is
 * plugged in, else onboard -- and any other is powered off. Chosen again whenever BlueZ says an
 * adapter came or went (ObjectManager InterfacesAdded/InterfacesRemoved for Adapter1).
 *
 * A NoInputNoOutput agent is registered (not as the default) and approves only a pairing Shelf
 * started: the adapter is not Pairable otherwise, and the agent rejects any other device.
 */
export async function createDbusBluez(): Promise<Bluez> {
  const bus = dbus.systemBus();
  const root = await bus.getProxyObject(BLUEZ, "/");
  const om = root.getInterface("org.freedesktop.DBus.ObjectManager");

  // ClientInterface members are typed as bare `Function`; cast once, here, for the whole file.
  const managed = async (): Promise<Managed> => (await (om.GetManagedObjects as () => Promise<unknown>)()) as Managed;
  const iface = async (path: string, name: string): Promise<Record<string, (...args: unknown[]) => Promise<unknown>>> =>
    (await bus.getProxyObject(BLUEZ, path)).getInterface(name) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const setAdapter = async (path: string, prop: "Powered" | "Pairable", on: boolean): Promise<void> => {
    await (await iface(path, PROPS)).Set!(ADAPTER, prop, new dbus.Variant("b", on));
  };

  const adapters = async (): Promise<AdapterInfo[]> => {
    const objs = await managed();
    // Sorted so "the first USB adapter" is hci1 before hci2, whatever order BlueZ answers in.
    const paths = Object.keys(objs).filter((p) => objs[p]![ADAPTER]).sort();
    return Promise.all(paths.map(async (path) => ({
      path,
      address: String(v<string>(objs[path]![ADAPTER], "Address") ?? ""),
      powered: v<boolean>(objs[path]![ADAPTER], "Powered") === true,
      bus: await readBus(path),
    })));
  };
  // The chosen adapter's path; null = choose again on next use.
  let active: string | null = null;
  let choosing: Promise<string> | null = null;
  const choose = async (): Promise<string> => {
    const { active: chosen, powerOn, powerOff } = chooseAdapter(await adapters());
    if (!chosen) throw new Error("no Bluetooth adapter");
    if (powerOn) {
      await setAdapter(chosen.path, "Powered", true)
        .catch((e: unknown) => console.error(`bluetooth: could not power ${chosen.path} on:`, e));
    }
    for (const other of powerOff) {
      await setAdapter(other.path, "Powered", false)
        .catch((e: unknown) => console.error(`bluetooth: could not power ${other.path} off:`, e));
    }
    if (chosen.path !== active) console.log(`bluetooth: using ${chosen.path} (${chosen.bus})`);
    active = chosen.path;
    return chosen.path;
  };
  const adapterPath = async (): Promise<string> =>
    active ?? (choosing ??= choose().finally(() => { choosing = null; }));
  const devicePath = async (address: string): Promise<string> =>
    `${await adapterPath()}/dev_${address.toUpperCase().replace(/:/g, "_")}`;

  // The agent: BlueZ calls these during pairing. A speaker needs none of them answered with data.
  const approve = (device: string): void => {
    if (!mayApprove(device, pairing)) throw new dbus.DBusError("org.bluez.Error.Rejected", "not a pairing Shelf started");
  };
  class Agent extends dbus.interface.Interface {
    Release(): void {}
    RequestAuthorization(device: string): void { approve(device); }
    AuthorizeService(device: string, _uuid: string): void { approve(device); }
    RequestConfirmation(device: string, _passkey: number): void { approve(device); }
    Cancel(): void {}
  }
  Agent.configureMembers({
    methods: {
      Release: { inSignature: "", outSignature: "" },
      RequestAuthorization: { inSignature: "o", outSignature: "" },
      AuthorizeService: { inSignature: "os", outSignature: "" },
      RequestConfirmation: { inSignature: "ou", outSignature: "" },
      Cancel: { inSignature: "", outSignature: "" },
    },
  });
  bus.export(AGENT_PATH, new Agent("org.bluez.Agent1"));
  const agents = await iface("/org/bluez", "org.bluez.AgentManager1");
  await agents.RegisterAgent!(AGENT_PATH, "NoInputNoOutput");
  const setPairable = async (on: boolean): Promise<void> => { await setAdapter(await adapterPath(), "Pairable", on); };
  await setPairable(false).catch((e: unknown) => console.error("bluetooth: could not make the adapter non-pairable:", e));

  // A dongle plugged in or pulled out: choose again (which powers the choice on -- it may be the
  // onboard adapter this helper powered off earlier) and keep it non-pairable.
  const rechoose = (): void => {
    const was = active;
    active = null;
    void adapterPath().then(async (path) => {
      if (path === was) return;
      await setAdapter(path, "Pairable", false);
    }).catch((e: unknown) => console.error("bluetooth: could not switch adapters:", e));
  };
  om.on("InterfacesAdded", (_path: string, ifaces: Record<string, unknown>) => { if (ifaces[ADAPTER]) rechoose(); });
  om.on("InterfacesRemoved", (_path: string, names: string[]) => { if (names.includes(ADAPTER)) rechoose(); });

  return {
    async adapterAddress() { return String(v<string>((await managed())[await adapterPath()]![ADAPTER], "Address") ?? ""); },
    async powered() { return v<boolean>((await managed())[await adapterPath()]![ADAPTER], "Powered") === true; },
    adapters,
    async powerOn() { await setAdapter(await adapterPath(), "Powered", true); },
    async startDiscovery() {
      const a = await iface(await adapterPath(), ADAPTER);
      await a.SetDiscoveryFilter!({ Transport: new dbus.Variant("s", "bredr") });
      await a.StartDiscovery!();
    },
    async stopDiscovery() { await (await iface(await adapterPath(), ADAPTER)).StopDiscovery!(); },
    async devices(): Promise<RawDevice[]> {
      const [objs, adapter] = await Promise.all([managed(), adapterPath()]);
      return Object.values(objs).flatMap((o) => {
        const d = o[DEVICE];
        // Pairings are per adapter: only the chosen one's devices.
        if (!d || v<string>(d, "Adapter") !== adapter) return [];
        return [{
          address: String(v<string>(d, "Address") ?? ""), name: v<string>(d, "Name"), alias: v<string>(d, "Alias"),
          paired: v<boolean>(d, "Paired") === true, connected: v<boolean>(d, "Connected") === true,
          cls: v<number>(d, "Class"), uuids: v<string[]>(d, "UUIDs") ?? [],
        }];
      });
    },
    // The agent's window (see Bluez.allowPairing): api.ts holds it open across pair and trust.
    allowPairing(a) { pairing.add(a.toUpperCase()); },
    endPairing(a) { pairing.delete(a.toUpperCase()); },
    async pair(a) {
      try {
        await setPairable(true);
        await (await iface(await devicePath(a), DEVICE)).Pair!();
      } finally {
        await setPairable(false).catch(() => undefined);
      }
    },
    async trust(a) { await (await iface(await devicePath(a), PROPS)).Set!(DEVICE, "Trusted", new dbus.Variant("b", true)); },
    async connect(a) { await (await iface(await devicePath(a), DEVICE)).Connect!(); },
    async disconnect(a) { await (await iface(await devicePath(a), DEVICE)).Disconnect!(); },
    async remove(a) { await (await iface(await adapterPath(), ADAPTER)).RemoveDevice!(await devicePath(a)); },
  };
}
