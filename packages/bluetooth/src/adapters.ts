import { realpath as fsRealpath } from "node:fs/promises";

export type Bus = "usb" | "onboard";
/** One Bluetooth adapter BlueZ reports, and the bus it hangs off. */
export interface AdapterInfo { path: string; address: string; powered: boolean; bus: Bus }

/**
 * Which adapter Shelf uses: the first USB one if any, else onboard; powered on if it is off. Any
 * other adapter that is on is to be powered off, so speakers only ever see one of us.
 *
 * Why USB wins: the Pi's onboard Bluetooth sits on a UART, and LDAC crackled on it (2026-10-08).
 * See docs/superpowers/specs/2026-10-08-bluetooth-codec-choice.md.
 */
export function chooseAdapter(adapters: AdapterInfo[]): { active: AdapterInfo | null; powerOn: boolean; powerOff: AdapterInfo[] } {
  const active = adapters.find((a) => a.bus === "usb") ?? adapters[0] ?? null;
  return {
    active,
    // The chosen one may be off: onboard, powered off by this helper while a dongle was in.
    powerOn: active !== null && !active.powered,
    powerOff: adapters.filter((a) => a !== active && a.powered),
  };
}

/**
 * The bus from the adapter's sysfs device path. BlueZ's Modalias can't tell: the Pi's onboard
 * adapter reports `usb:v1D6Bp0246...` (BlueZ's default DeviceID). sysfs can -- onboard resolves
 * under `.../serial0/serial0-0`, a dongle somewhere under `/usbN/`.
 */
export function busFromDevicePath(devicePath: string): Bus {
  return /\/usb\d*\//.test(`${devicePath}/`) ? "usb" : "onboard";
}

/** The bus of BlueZ's `/org/bluez/hciN`, via `/sys/class/bluetooth/hciN/device`. Unreadable: onboard. */
export async function readBus(objectPath: string, realpath: (p: string) => Promise<string> = fsRealpath): Promise<Bus> {
  const hci = objectPath.split("/").pop() ?? "";
  try {
    return busFromDevicePath(await realpath(`/sys/class/bluetooth/${hci}/device`));
  } catch {
    return "onboard";
  }
}
