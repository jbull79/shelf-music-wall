import { describe, expect, it } from "vitest";
import { createSourceProbe } from "./probe.js";
import type { Source } from "./sources.js";

const nas = { id: 2, kind: "smb", label: "Nas", path: "/music/nas/2", enabled: true } as Source;
const local = { id: 1, kind: "local", label: "This Pi", path: "/ignored", enabled: true } as Source;

describe("createSourceProbe", () => {
  it("a source that lists its music answers", async () => {
    const probe = createSourceProbe({ musicPath: "/music/local", readdir: async () => ["Radiohead"] });
    expect(await probe(nas)).toEqual({ ok: true });
  });

  it("the local source is read at the music path", async () => {
    const seen: string[] = [];
    const probe = createSourceProbe({ musicPath: "/music/local", readdir: async (p) => { seen.push(p); return ["a"]; } });
    await probe(local);
    expect(seen).toEqual(["/music/local"]);
  });

  it("an empty music folder is not a healthy source", async () => {
    const probe = createSourceProbe({ musicPath: "/m", readdir: async () => [] });
    expect(await probe(nas)).toEqual({ ok: false, error: "/music/nas/2 is empty" });
  });

  it("an error says what it was", async () => {
    const probe = createSourceProbe({ musicPath: "/m", readdir: async () => { throw new Error("EHOSTDOWN: host is down"); } });
    expect(await probe(nas)).toEqual({ ok: false, error: "EHOSTDOWN: host is down" });
  });

  it("a share that hangs is called unanswering after the limit, not waited on for minutes", async () => {
    // a hung CIFS mount blocks a read until the kernel gives up, 180 s later (shelf, 2026-10-26)
    const probe = createSourceProbe({ musicPath: "/m", timeoutMs: 20, readdir: () => new Promise(() => {}) });
    const t0 = Date.now();
    expect(await probe(nas)).toEqual({ ok: false, error: "no answer in 0.02 s" });
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it("asks a hung share once, not again every check: each blocked read holds one of Node's four file threads", async () => {
    let reads = 0;
    let finish: (v: string[]) => void = () => {};
    const probe = createSourceProbe({ musicPath: "/m", timeoutMs: 10, readdir: () => { reads++; return reads === 1 ? new Promise((r) => { finish = r; }) : Promise.resolve(["a"]); } });
    await probe(nas);
    await probe(nas);
    expect(reads).toBe(1);
    finish(["back"]); // the kernel lets the read go
    await new Promise((r) => setTimeout(r, 0));
    expect(await probe(nas)).toEqual({ ok: true });
    expect(reads).toBe(2);
  });
});
