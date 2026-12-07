import { access, readFile } from "node:fs/promises";

/**
 * Is there an optical drive, and is there a disc in it?
 *
 * The rule this exists for, in the owner's words: *no point in showing any of this in the UI unless
 * a cd drive is detected*. A wall with no drive must look exactly as it does today — no ripping
 * menu, no empty panel, no disabled button explaining what you cannot do. Same shape as
 * `canAddShares` when the mount sidecar is absent.
 *
 * Detection is live rather than boot-time: a drive plugged in later appears without a restart.
 * That matters here more than usual, because the drive on the test bench browns out and drops
 * off the bus mid-session, so "was there a drive when the server started" is not a useful
 * question.
 */

export interface DriveStatus {
  /** False means the whole rip UI renders nothing at all. */
  drive: boolean;
  /** Null when there is no drive to ask. */
  disc: "none" | "ready" | null;
  /** The device, for logs and for the sidecar. */
  device: string | null;
}

export const NO_DRIVE: DriveStatus = { drive: false, disc: null, device: null };

/** The devices a Pi presents an optical drive as, first match wins. */
const DEVICES = ["/dev/sr0", "/dev/cdrom", "/dev/sr1"];

export interface DriveProbe {
  status(): Promise<DriveStatus>;
}

/**
 * Reads the real machine.
 *
 * Presence is a device node; whether a disc is loaded is read from sysfs rather than by opening
 * the device, because opening a drive with no disc blocks for seconds while it spins up looking
 * for one — long enough that a settings panel polling every few seconds would wedge.
 */
export function createDriveProbe(opts: {
  devices?: string[];
  readImpl?: (path: string) => Promise<string>;
  existsImpl?: (path: string) => Promise<boolean>;
} = {}): DriveProbe {
  const devices = opts.devices ?? DEVICES;
  const exists = opts.existsImpl ?? (async (p: string) => {
    try { await access(p); return true; } catch { return false; }
  });
  const read = opts.readImpl ?? (async (p: string) => readFile(p, "utf8"));

  return {
    async status(): Promise<DriveStatus> {
      for (const device of devices) {
        if (!(await exists(device))) continue;

        // /sys/block/sr0/size says whether media is loaded without opening the device. Absent
        // or unreadable is not a failure: the drive is still there, we simply cannot say what
        // is in it, and "none" is better than a lie either way.
        const name = device.split("/").pop()!;
        let disc: DriveStatus["disc"] = "none";
        try {
          const raw = await read(`/sys/block/${name}/size`);
          // A drive with no disc reports size 0. Any positive size means media is loaded and
          // readable, which is exactly the question being asked.
          disc = Number(raw.trim()) > 0 ? "ready" : "none";
        } catch {
          // Already "none".
        }
        return { drive: true, disc, device };
      }
      return NO_DRIVE;
    },
  };
}

/**
 * A stand-in for a machine with no drive attached.
 *
 * The plan is explicit that the hardware blocker is not a development blocker: the sidecar can
 * be built against a fake drive and the UI against a stubbed status, and only the last mile —
 * a real disc, real audio — needs the drive to behave. The bench drive currently browns out on
 * spin-up (`error -71`), so this is what everything above is written against.
 */
export function createStubDrive(status: DriveStatus = NO_DRIVE): DriveProbe {
  return { status: async () => status };
}

/** A drive with a disc in it, for tests and for demonstrating the UI. */
export const STUB_DISC: DriveStatus = { drive: true, disc: "ready", device: "/dev/sr0" };
