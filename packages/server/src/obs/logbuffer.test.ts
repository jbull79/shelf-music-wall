import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogBuffer } from "./logbuffer.js";

let restore: (() => void) | null = null;
afterEach(() => { restore?.(); restore = null; });

describe("log buffer", () => {
  it("captures warnings and errors newest-first, and still prints them", () => {
    const buf = createLogBuffer();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    restore = buf.capture();

    console.warn("first");
    console.error("second");

    const recent = buf.recent();
    expect(recent.map((e) => [e.level, e.message])).toEqual([
      ["error", "second"],
      ["warn", "first"],
    ]);
    // The originals still ran -- nothing is swallowed.
    expect(warnSpy).toHaveBeenCalled();
    expect(errSpy).toHaveBeenCalled();
    restore();
    warnSpy.mockRestore();
    errSpy.mockRestore();
  });

  it("does not capture info-level console.log", () => {
    const buf = createLogBuffer();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    restore = buf.capture();
    console.log("chatter");
    expect(buf.recent()).toEqual([]);
    logSpy.mockRestore();
  });

  it("keeps only the last `max` entries", () => {
    const buf = createLogBuffer(3);
    for (let i = 0; i < 5; i++) buf.add("warn", `m${i}`);
    expect(buf.recent().map((e) => e.message)).toEqual(["m4", "m3", "m2"]);
  });

  it("renders an Error with its stack, and an object as JSON", () => {
    const buf = createLogBuffer();
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    restore = buf.capture();
    console.error("boom:", new Error("nope"));
    console.error({ code: 42 });
    const [obj, err] = buf.recent(); // newest first: object logged last
    expect(err!.message).toContain("nope");
    expect(obj!.message).toBe('{"code":42}');
    errSpy.mockRestore();
  });
});
