import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

describe("loadConfig", () => {
  it("applies defaults when the environment is empty", () => {
    const c = loadConfig({});
    expect(c.port).toBe(8080);
    expect(c.dbPath).toBe("/data/shelf.db");
    expect(c.artCachePath).toBe("/data/art");
    expect(c.syncIntervalMs).toBe(300_000);
  });

  it("defaults the kiosk bind host to 0.0.0.0 and honours the override", () => {
    expect(loadConfig({}).kioskHost).toBe("0.0.0.0");
    expect(loadConfig({ SHELF_KIOSK_HOST: "127.0.0.1" }).kioskHost).toBe("127.0.0.1");
  });

  // The stand-in outputs are invented (a HiFiBerry and a Bluetooth speaker that are not there),
  // and nothing can play to a local output yet: offering them by default put two dead choices
  // in the real wall's speaker picker.
  it("offers no local outputs unless asked, and the stand-ins only by name", () => {
    expect(loadConfig({}).audioDevices).toBe("none");
    expect(loadConfig({ SHELF_AUDIO_DEVICES: "stub" }).audioDevices).toBe("stub");
    expect(loadConfig({ SHELF_AUDIO_DEVICES: "pactl" }).audioDevices).toBe("pactl");
    expect(loadConfig({ SHELF_AUDIO_DEVICES: "anything" }).audioDevices).toBe("none");
  });

  it("pairing is wall-only unless SHELF_PAIRING_FROM_LAN is exactly 1", () => {
    expect(loadConfig({}).pairingFromLan).toBe(false);
    expect(loadConfig({ SHELF_PAIRING_FROM_LAN: "0" }).pairingFromLan).toBe(false);
    expect(loadConfig({ SHELF_PAIRING_FROM_LAN: "" }).pairingFromLan).toBe(false);
    expect(loadConfig({ SHELF_PAIRING_FROM_LAN: "1" }).pairingFromLan).toBe(true);
  });

  it("reads overrides from the environment", () => {
    const c = loadConfig({ SHELF_PORT: "9999", NAVIDROME_URL: "http://nd:4533" });
    expect(c.port).toBe(9999);
    expect(c.navidromeUrl).toBe("http://nd:4533");
  });

  it("defaults the navidrome user to admin, the account navidrome provisions itself", () => {
    // ND_DEVAUTOCREATEADMINPASSWORD always names the account "admin"; the name is not
    // configurable, so any other default silently authenticates as a user that does not exist.
    expect(loadConfig({}).navidromeUser).toBe("admin");
  });

  it("rejects a non-numeric port rather than silently defaulting", () => {
    expect(() => loadConfig({ SHELF_PORT: "banana" })).toThrow(/SHELF_PORT/);
  });

  it("rejects a whitespace-only value rather than silently defaulting or binding a random port", () => {
    // Number(" ") is 0, which used to sail through Number.isFinite and bind a
    // random port instead of failing loudly on an obvious misconfiguration.
    expect(() => loadConfig({ SHELF_PORT: " " })).toThrow(/SHELF_PORT/);
  });

  it("rejects an empty-string value rather than silently defaulting", () => {
    expect(() => loadConfig({ SHELF_PORT: "" })).toThrow(/SHELF_PORT/);
  });

  it("rejects a hex-formatted value", () => {
    // Number("0x10") is 16 -- a plain integer parser must not accept it.
    expect(() => loadConfig({ SHELF_PORT: "0x10" })).toThrow(/SHELF_PORT/);
  });

  it("rejects a decimal value", () => {
    expect(() => loadConfig({ SHELF_PORT: "8080.5" })).toThrow(/SHELF_PORT/);
  });

  it("rejects a port outside the valid port range", () => {
    expect(() => loadConfig({ SHELF_PORT: "0" })).toThrow(/SHELF_PORT/);
    expect(() => loadConfig({ SHELF_PORT: "-1" })).toThrow(/SHELF_PORT/);
    expect(() => loadConfig({ SHELF_PORT: "70000" })).toThrow(/SHELF_PORT/);
  });

  it("accepts the edges of the valid port range", () => {
    expect(loadConfig({ SHELF_PORT: "1" }).port).toBe(1);
    expect(loadConfig({ SHELF_PORT: "65535" }).port).toBe(65535);
  });

  it("rejects a sync interval low enough to busy-loop, naming the key", () => {
    // SHELF_SYNC_INTERVAL_MS=" " used to become 0 via Number(" ") === 0, and
    // setInterval(fn, 0) busy-loops indefinitely. -1 clamps to the same behaviour.
    expect(() => loadConfig({ SHELF_SYNC_INTERVAL_MS: " " })).toThrow(/SHELF_SYNC_INTERVAL_MS/);
    expect(() => loadConfig({ SHELF_SYNC_INTERVAL_MS: "0" })).toThrow(/SHELF_SYNC_INTERVAL_MS/);
    expect(() => loadConfig({ SHELF_SYNC_INTERVAL_MS: "-1" })).toThrow(/SHELF_SYNC_INTERVAL_MS/);
  });

  it("accepts a sync interval at the documented floor", () => {
    expect(loadConfig({ SHELF_SYNC_INTERVAL_MS: "1000" }).syncIntervalMs).toBe(1000);
  });
});

describe("bluetooth socket", () => {
  it("knows the Bluetooth helper's socket only when told", () => {
    expect(loadConfig({}).bluetoothSocket).toBeNull();
    expect(loadConfig({ SHELF_BLUETOOTH_SOCKET: "/run/shelf/bluetooth.sock" }).bluetoothSocket).toBe("/run/shelf/bluetooth.sock");
  });
});

describe("network", () => {
  it("knows the network helper's socket only when told", () => {
    expect(loadConfig({}).networkSocket).toBeNull();
    expect(loadConfig({ SHELF_NETWORK_SOCKET: "/run/shelf-net/network.sock" }).networkSocket).toBe("/run/shelf-net/network.sock");
  });

  it("trusts its own interfaces in a container only with host networking said, exactly 1", () => {
    expect(loadConfig({}).hostNetwork).toBe(false);
    expect(loadConfig({ SHELF_HOST_NETWORK: "true" }).hostNetwork).toBe(false);
    expect(loadConfig({ SHELF_HOST_NETWORK: "1" }).hostNetwork).toBe(true);
  });
});
