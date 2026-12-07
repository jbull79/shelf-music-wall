import { describe, expect, it, vi } from "vitest";
import { busFromDevicePath, chooseAdapter, readBus, type AdapterInfo } from "./adapters.js";

const onboard: AdapterInfo = { path: "/org/bluez/hci0", address: "D8:3A:DD:00:00:01", powered: true, bus: "onboard" };
const usb: AdapterInfo = { path: "/org/bluez/hci1", address: "00:1A:7D:00:00:02", powered: false, bus: "usb" };
const usb2: AdapterInfo = { path: "/org/bluez/hci2", address: "00:1A:7D:00:00:03", powered: true, bus: "usb" };

describe("choosing the adapter", () => {
  it("prefers a USB adapter and powers the others off", () => {
    expect(chooseAdapter([onboard, usb])).toEqual({ active: usb, powerOn: true, powerOff: [onboard] });
  });
  it("takes the first USB adapter when there are several", () => {
    expect(chooseAdapter([onboard, usb, usb2])).toEqual({ active: usb, powerOn: true, powerOff: [onboard, usb2] });
  });
  it("falls back to onboard", () => {
    expect(chooseAdapter([onboard])).toEqual({ active: onboard, powerOn: false, powerOff: [] });
  });
  it("only powers off what is on", () => {
    expect(chooseAdapter([usb2, { ...onboard, powered: false }])).toEqual({ active: usb2, powerOn: false, powerOff: [] });
  });
  // e.g. onboard, which this helper powered off while a dongle was in, once the dongle is pulled.
  it("powers the chosen adapter on if it is off", () => {
    expect(chooseAdapter([{ ...onboard, powered: false }]).powerOn).toBe(true);
  });
  it("has nothing to choose with no adapters", () => {
    expect(chooseAdapter([])).toEqual({ active: null, powerOn: false, powerOff: [] });
  });
});

describe("which bus an adapter is on", () => {
  // shelf 2026-10-08: the onboard adapter hangs off the UART; BlueZ's Modalias says usb: anyway.
  it("reads the Pi's UART adapter as onboard", () => {
    expect(busFromDevicePath("/sys/devices/platform/soc/fe201000.serial/tty/ttyAMA0/serial0/serial0-0")).toBe("onboard");
  });
  it("reads a dongle as usb", () => {
    expect(busFromDevicePath("/sys/devices/platform/scb/fd500000.pcie/pci0000:00/0000:00:00.0/0000:01:00.0/usb1/1-1/1-1.3/1-1.3:1.0")).toBe("usb");
  });
  it("resolves /sys/class/bluetooth/hciN/device from the BlueZ object path", async () => {
    const realpath = vi.fn(async () => "/sys/devices/platform/x/usb1/1-1/1-1:1.0");
    expect(await readBus("/org/bluez/hci1", realpath)).toBe("usb");
    expect(realpath).toHaveBeenCalledWith("/sys/class/bluetooth/hci1/device");
  });
  it("calls an adapter it can't read onboard", async () => {
    expect(await readBus("/org/bluez/hci0", async () => { throw new Error("ENOENT"); })).toBe("onboard");
  });
});
