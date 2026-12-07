import type { AdapterInfo } from "./adapters.js";

export interface BtDevice { address: string; name: string; paired: boolean; connected: boolean }
/** Raw BlueZ device properties, as much as filtering and listing need. */
export interface RawDevice {
  address: string; name: string | null; alias: string | null;
  paired: boolean; connected: boolean; cls: number | null; uuids: string[];
}
/** What the D-Bus layer must provide. Implemented by dbus.ts; faked in tests. */
export interface Bluez {
  /** Every adapter BlueZ reports, with its bus. The rest of this interface acts on the chosen one. */
  adapters(): Promise<AdapterInfo[]>;
  adapterAddress(): Promise<string>;
  powered(): Promise<boolean>;
  powerOn(): Promise<void>;
  startDiscovery(): Promise<void>;
  stopDiscovery(): Promise<void>;
  devices(): Promise<RawDevice[]>;
  /**
   * Open and close the agent's window for one address: it approves only a device inside one.
   * Held across pair *and* trust, since BlueZ may ask to authorise services after Pair returns.
   */
  allowPairing(address: string): void;
  endPairing(address: string): void;
  pair(address: string): Promise<void>;
  trust(address: string): Promise<void>;
  connect(address: string): Promise<void>;
  disconnect(address: string): Promise<void>;
  remove(address: string): Promise<void>;
}
/** `busy`: the speaker is mid-connection already (often connecting itself) -- wait, don't retry. */
export type Result = { ok: true } | { ok: false; error: string; busy?: true };
