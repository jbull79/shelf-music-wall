import { describe, expect, it, vi } from "vitest";
import { createDriveProbe, createStubDrive, NO_DRIVE, STUB_DISC } from "./drive.js";

const probe = (present: string[], size = "0") => createDriveProbe({
  existsImpl: async (p) => present.includes(p),
  readImpl: async () => size,
});

describe("is there a drive, and is there a disc in it", () => {
  /**
   * The rule the whole rip UI hangs on: a wall with no drive must look exactly as it does
   * today. No menu, no empty panel, no disabled button explaining what you cannot do.
   */
  it("says no drive when there is none", async () => {
    expect(await probe([]).status()).toEqual(NO_DRIVE);
  });

  it("finds the drive at the usual device", async () => {
    const s = await probe(["/dev/sr0"]).status();
    expect(s.drive).toBe(true);
    expect(s.device).toBe("/dev/sr0");
  });

  it("looks at more than one name, since a Pi does not always call it sr0", async () => {
    expect((await probe(["/dev/cdrom"]).status()).device).toBe("/dev/cdrom");
  });

  it("reports an empty drive as empty, not as absent", async () => {
    // The difference matters: no drive hides the UI entirely, an empty drive shows it waiting.
    const s = await probe(["/dev/sr0"], "0").status();
    expect(s.drive).toBe(true);
    expect(s.disc).toBe("none");
  });

  it("reports a loaded disc when the device has a size", async () => {
    expect((await probe(["/dev/sr0"], "1387800").status()).disc).toBe("ready");
  });

  /**
   * Reading sysfs rather than opening the device is deliberate: opening a drive with no disc
   * blocks for seconds while it spins up looking for one, long enough to wedge a settings
   * panel that polls.
   */
  it("still reports the drive when the disc state cannot be read", async () => {
    const p = createDriveProbe({
      existsImpl: async () => true,
      readImpl: async () => { throw new Error("ENOENT"); },
    });
    const s = await p.status();
    expect(s.drive).toBe(true);
    expect(s.disc).toBe("none");
  });

  it("does not read the disc state of a drive that is not there", async () => {
    const readImpl = vi.fn(async () => "0");
    await createDriveProbe({ existsImpl: async () => false, readImpl }).status();
    expect(readImpl).not.toHaveBeenCalled();
  });

  describe("the stand-in", () => {
    it("is no drive by default, which is every machine here today", async () => {
      expect(await createStubDrive().status()).toEqual(NO_DRIVE);
    });

    it("can pretend a disc is loaded, for building the UI against", async () => {
      expect(await createStubDrive(STUB_DISC).status()).toEqual(STUB_DISC);
    });
  });
});
