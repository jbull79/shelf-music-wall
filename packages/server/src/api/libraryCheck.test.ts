import { afterEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../index.js";
import type { CheckState } from "../catalog/libraryCheck.js";

let app: ReturnType<typeof buildServer>;
afterEach(async () => { await app?.close(); });

const STATE: CheckState = {
  checkedAt: "2026-10-21T14:39:00.000Z", fixing: null,
  findings: [
    { id: "cover:h1:a", kind: "cover", subject: "INXS – Greatest Hits", detail: "…", fixLabel: "Find its cover", ticked: true, error: null, unsure: null, fixable: true },
    { id: "playlist:/music/Playlists/Mix.m3u", kind: "playlist", subject: "Mix", detail: "…", fixLabel: "Add", ticked: false, error: null, unsure: null, fixable: true },
  ],
  fixed: [], left: [], trusted: 0, summary: null,
  corrections: [{ id: "singer:h1:c", kind: "singer", subject: "Various Artists – Chronicle", detail: "Filed under CCR", madeAt: "2026-10-23T20:00:00.000Z" }],
};

function fake() {
  return {
    state: vi.fn(() => STATE),
    tick: vi.fn(),
    fix: vi.fn(() => new Promise<void>(() => {})), // never finishes: the route must not wait
    undoCorrection: vi.fn(() => new Promise<boolean>(() => {})),
    addAll: vi.fn(() => new Promise<number>(() => {})), // never finishes: the route must not wait
    ignoreFile: vi.fn((id: string) => id === "playlist:/music/Playlists/Mix.m3u"),
    leave: vi.fn((id: string) => id === "cover:h1:a"),
    listAgain: vi.fn((id: string) => id === "cover:h1:a"),
    summarySeen: vi.fn(),
    summaryOpened: vi.fn(),
  };
}

describe("the library check's routes", () => {
  it("GET gives the state as it is", async () => {
    const libraryCheck = fake();
    app = buildServer({ libraryCheck });
    const res = await app.inject({ method: "GET", url: "/api/library/check" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(STATE);
  });

  it("a tick goes through and answers with the new state", async () => {
    const libraryCheck = fake();
    app = buildServer({ libraryCheck });
    const res = await app.inject({ method: "POST", url: "/api/library/check/tick", payload: { ids: ["cover:h1:a"], ticked: false } });
    expect(res.statusCode).toBe(200);
    expect(libraryCheck.tick).toHaveBeenCalledWith(["cover:h1:a"], false);
  });

  it("a fix answers 202 at once and runs in the background; all fixes every finding", async () => {
    const libraryCheck = fake();
    app = buildServer({ libraryCheck });
    const one = await app.inject({ method: "POST", url: "/api/library/check/fix", payload: { ids: ["cover:h1:a"] } });
    expect(one.statusCode).toBe(202);
    expect(libraryCheck.fix).toHaveBeenLastCalledWith(["cover:h1:a"], { again: false });
    const again = await app.inject({ method: "POST", url: "/api/library/check/fix", payload: { ids: ["cover:h1:a"], again: true } });
    expect(again.statusCode).toBe(202);
    expect(libraryCheck.fix).toHaveBeenLastCalledWith(["cover:h1:a"], { again: true });
    // all: every finding but the playlist files, which are asked about one at a time
    const all = await app.inject({ method: "POST", url: "/api/library/check/fix", payload: { all: true } });
    expect(all.statusCode).toBe(202);
    expect(libraryCheck.fix).toHaveBeenLastCalledWith(["cover:h1:a"], { again: false });
  });

  it("undo answers 202 and an unknown id 404", async () => {
    const libraryCheck = fake();
    app = buildServer({ libraryCheck });
    const ok = await app.inject({ method: "POST", url: "/api/library/check/undo", payload: { id: "singer:h1:c" } });
    expect(ok.statusCode).toBe(202);
    expect(libraryCheck.undoCorrection).toHaveBeenCalledWith("singer:h1:c");
    expect((await app.inject({ method: "POST", url: "/api/library/check/undo", payload: { id: "singer:nope" } })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: "/api/library/check/undo", payload: {} })).statusCode).toBe(400);
  });

  it("ignore answers 200, an unknown id 404; add-all answers 202", async () => {
    const libraryCheck = fake();
    app = buildServer({ libraryCheck });
    const ok = await app.inject({ method: "POST", url: "/api/library/check/ignore", payload: { id: "playlist:/music/Playlists/Mix.m3u" } });
    expect(ok.statusCode).toBe(200);
    expect(libraryCheck.ignoreFile).toHaveBeenCalledWith("playlist:/music/Playlists/Mix.m3u");
    expect((await app.inject({ method: "POST", url: "/api/library/check/ignore", payload: { id: "stray:/nope.m3u" } })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: "/api/library/check/ignore", payload: {} })).statusCode).toBe(400);
    const all = await app.inject({ method: "POST", url: "/api/library/check/add-all" });
    expect(all.statusCode).toBe(202);
    expect(libraryCheck.addAll).toHaveBeenCalled();
  });

  it("leave and list again answer 200, an unknown id 404 (2026-11-27)", async () => {
    const libraryCheck = fake();
    app = buildServer({ libraryCheck });
    for (const [url, fn] of [["/api/library/check/leave", libraryCheck.leave], ["/api/library/check/list-again", libraryCheck.listAgain]] as const) {
      expect((await app.inject({ method: "POST", url, payload: { id: "cover:h1:a" } })).statusCode).toBe(200);
      expect(fn).toHaveBeenCalledWith("cover:h1:a");
      expect((await app.inject({ method: "POST", url, payload: { id: "nope" } })).statusCode).toBe(404);
      expect((await app.inject({ method: "POST", url, payload: {} })).statusCode).toBe(400);
    }
  });

  it("summary seen answers 200 and forgets it", async () => {
    const libraryCheck = fake();
    app = buildServer({ libraryCheck });
    const ok = await app.inject({ method: "POST", url: "/api/library/check/summary/seen", payload: { sourceId: 2 } });
    expect(ok.statusCode).toBe(200);
    expect(libraryCheck.summarySeen).toHaveBeenCalledWith(2);
    expect((await app.inject({ method: "POST", url: "/api/library/check/summary/seen", payload: { sourceId: "x" } })).statusCode).toBe(400);
  });

  it("summary opened answers 200 and records it (review M4)", async () => {
    const libraryCheck = fake();
    app = buildServer({ libraryCheck });
    const ok = await app.inject({ method: "POST", url: "/api/library/check/summary/opened", payload: { sourceId: 2 } });
    expect(ok.statusCode).toBe(200);
    expect(libraryCheck.summaryOpened).toHaveBeenCalledWith(2);
    expect((await app.inject({ method: "POST", url: "/api/library/check/summary/opened", payload: {} })).statusCode).toBe(400);
  });

  it("a bad body is a 400, and the routes are absent without a check", async () => {
    app = buildServer({ libraryCheck: fake() });
    expect((await app.inject({ method: "POST", url: "/api/library/check/fix", payload: { ids: "x" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/library/check/tick", payload: { ids: [] } })).statusCode).toBe(400);
    await app.close();
    app = buildServer({});
    expect((await app.inject({ method: "GET", url: "/api/library/check" })).statusCode).toBe(404);
  });
});
