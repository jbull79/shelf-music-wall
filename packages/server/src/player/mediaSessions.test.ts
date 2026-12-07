import { describe, expect, it } from "vitest";
import { createMediaSessions } from "./mediaSessions.js";

describe("media sessions", () => {
  it("authorises only the tracks in its own queue", () => {
    const s = createMediaSessions();
    const token = s.open(["h1:a", "h1:b"]);
    expect(s.allows(token, "h1:a")).toBe(true);
    expect(s.allows(token, "h1:b")).toBe(true);
    // The whole point: holding the token is not a licence to walk the library.
    expect(s.allows(token, "h1:elsewhere")).toBe(false);
  });

  it("refuses a wrong or absent token", () => {
    const s = createMediaSessions();
    s.open(["h1:a"]);
    expect(s.allows("not-the-token", "h1:a")).toBe(false);
    expect(s.allows("", "h1:a")).toBe(false);
  });

  it("issues an unguessable token, different every time", () => {
    const s = createMediaSessions();
    const a = s.open(["h1:a"]);
    const b = s.open(["h1:a"]);
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(40); // 32 bytes base64url
  });

  it("closing revokes immediately -- the reason this is not a signed URL", () => {
    const s = createMediaSessions();
    const token = s.open(["h1:a"]);
    expect(s.allows(token, "h1:a")).toBe(true);
    s.close();
    expect(s.allows(token, "h1:a")).toBe(false);
    expect(s.current()).toBeNull();
  });

  it("opening again replaces the old session, so the old token dies with it", () => {
    const s = createMediaSessions();
    const first = s.open(["h1:a"]);
    const second = s.open(["h1:b"]);
    expect(s.allows(first, "h1:a")).toBe(false);
    expect(s.allows(second, "h1:b")).toBe(true);
  });

  it("expires after an idle period, the backstop for a disconnect never observed", () => {
    let t = 1000;
    const s = createMediaSessions({ maxIdleMs: 5000, now: () => t });
    const token = s.open(["h1:a"]);

    t = 4000; // still within the window, and this use pushes it out
    expect(s.allows(token, "h1:a")).toBe(true);

    t = 8000; // 4s since last use, still alive
    expect(s.allows(token, "h1:a")).toBe(true);

    t = 20000; // long silent
    expect(s.allows(token, "h1:a")).toBe(false);
    expect(s.current()).toBeNull();
  });

  it("use keeps it alive, so a long album does not expire mid-play", () => {
    let t = 0;
    const s = createMediaSessions({ maxIdleMs: 1000, now: () => t });
    const token = s.open(["h1:a"]);
    for (let i = 0; i < 10; i++) {
      t += 900;
      expect(s.allows(token, "h1:a")).toBe(true);
    }
  });
});
