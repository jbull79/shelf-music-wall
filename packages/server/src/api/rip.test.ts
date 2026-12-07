import { afterEach, describe, expect, it } from "vitest";
import { buildServer } from "../index.js";
import { createStubDrive, NO_DRIVE, STUB_DISC } from "../rip/drive.js";

let app: ReturnType<typeof buildServer>;
afterEach(async () => { await app?.close(); });

describe("rip status", () => {
  /**
   * The rule the whole rip feature hangs on, in the owner's words: no point showing any of this in
   * the UI unless a drive is detected. The wall must look exactly as it does today.
   */
  it("says there is no drive, so the wall shows nothing", async () => {
    app = buildServer({ drive: createStubDrive() });
    const res = await app.inject({ url: "/api/rip/status" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(NO_DRIVE);
    expect(res.json().drive).toBe(false);
  });

  it("reports a loaded disc when there is one", async () => {
    app = buildServer({ drive: createStubDrive(STUB_DISC) });
    expect((await app.inject({ url: "/api/rip/status" })).json()).toEqual(STUB_DISC);
  });

  it("distinguishes an empty drive from no drive at all", async () => {
    // The difference decides whether the UI appears: no drive hides it, an empty drive shows
    // it waiting for a disc.
    app = buildServer({ drive: createStubDrive({ drive: true, disc: "none", device: "/dev/sr0" }) });
    const body = (await app.inject({ url: "/api/rip/status" })).json();
    expect(body.drive).toBe(true);
    expect(body.disc).toBe("none");
  });

  it("has no route at all where nothing can probe a drive", async () => {
    app = buildServer({});
    expect((await app.inject({ url: "/api/rip/status" })).statusCode).toBe(404);
  });
});
