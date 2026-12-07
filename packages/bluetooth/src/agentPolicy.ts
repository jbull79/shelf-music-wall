const DEVICE_PATH = /\/dev_([0-9A-F]{2}(?:_[0-9A-F]{2}){5})$/i;

/** "/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF" -> "AA:BB:CC:DD:EE:FF", or null if it is not a device path. */
export function addressOfDevicePath(path: string): string | null {
  const m = DEVICE_PATH.exec(path);
  return m ? m[1]!.replace(/_/g, ":").toUpperCase() : null;
}

/** The agent approves only a device Shelf is pairing right now. `pairing` holds uppercase addresses. */
export function mayApprove(path: string, pairing: ReadonlySet<string>): boolean {
  const address = addressOfDevicePath(path);
  return address !== null && pairing.has(address);
}
