import { describe, expect, it } from "vitest";
import { isAudioDevice } from "./filter.js";

const A2DP_SINK = "0000110b-0000-1000-8000-00805f9b34fb";
const raw = (o: Partial<Parameters<typeof isAudioDevice>[0]>) => ({
  address: "AA:BB:CC:DD:EE:FF", name: "x", alias: null, paired: false, connected: false, cls: null, uuids: [], ...o,
});

describe("isAudioDevice", () => {
  it("accepts a speaker by its A2DP sink service", () => expect(isAudioDevice(raw({ uuids: [A2DP_SINK] }), "11:22:33:44:55:66")).toBe(true));
  it("accepts a speaker by class (major class audio/video, 0x04)", () => expect(isAudioDevice(raw({ cls: 0x240414 }), "11:22:33:44:55:66")).toBe(true));
  it("rejects a phone (major class 0x02)", () => expect(isAudioDevice(raw({ cls: 0x5a020c }), "11:22:33:44:55:66")).toBe(false));
  it("rejects a keyboard (major class 0x05)", () => expect(isAudioDevice(raw({ cls: 0x002540 }), "11:22:33:44:55:66")).toBe(false));
  it("never lists the adapter itself", () => expect(isAudioDevice(raw({ address: "E4:5F:01:0F:52:67", uuids: [A2DP_SINK] }), "E4:5F:01:0F:52:67")).toBe(false));
  it("rejects a device that says nothing about itself", () => expect(isAudioDevice(raw({}), "11:22:33:44:55:66")).toBe(false));
});
