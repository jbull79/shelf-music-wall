import { expect, it } from "vitest";
import { addressOfDevicePath, mayApprove } from "./agentPolicy.js";

const path = "/org/bluez/hci0/dev_aa_BB_CC_DD_EE_FF";

it("maps a device path to an uppercase address", () => {
  expect(addressOfDevicePath(path)).toBe("AA:BB:CC:DD:EE:FF");
});
it("returns null for a malformed path", () => {
  expect(addressOfDevicePath("/org/bluez/hci0")).toBeNull();
  expect(addressOfDevicePath("/org/bluez/hci0/dev_AA_BB")).toBeNull();
  expect(addressOfDevicePath("")).toBeNull();
});
it("approves an address in the pairing set, case-insensitively", () => {
  expect(mayApprove(path, new Set(["AA:BB:CC:DD:EE:FF"]))).toBe(true);
});
it("rejects an address not in the set and a malformed path", () => {
  expect(mayApprove(path, new Set(["11:22:33:44:55:66"]))).toBe(false);
  expect(mayApprove(path, new Set())).toBe(false);
  expect(mayApprove("/nope", new Set(["AA:BB:CC:DD:EE:FF"]))).toBe(false);
});
