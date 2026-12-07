import type { RawDevice } from "./types.js";

/** A2DP sink: "I can play audio you send me". The one service a speaker must have. */
const A2DP_SINK = "0000110b-0000-1000-8000-00805f9b34fb";
/** Major device class 4 = Audio/Video (speakers, headphones, soundbars). Bits 8-12 of the class. */
const MAJOR_AUDIO_VIDEO = 0x04;

/**
 * Whether a device belongs in "Bluetooth speakers".
 *
 * The service list is the better evidence (it says what the device does); the class is what a
 * device advertises before it has been asked, so it is what a scan sees first. Either will do.
 * The adapter itself is never a speaker -- an earlier stand-in listed it as one.
 */
export function isAudioDevice(d: RawDevice, adapterAddress: string): boolean {
  if (d.address.toUpperCase() === adapterAddress.toUpperCase()) return false;
  if (d.uuids.some((u) => u.toLowerCase() === A2DP_SINK)) return true;
  return d.cls !== null && ((d.cls >> 8) & 0x1f) === MAJOR_AUDIO_VIDEO;
}
