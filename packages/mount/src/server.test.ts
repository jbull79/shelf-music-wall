import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answersWithin, createMountServer } from "./server.js";

let root: string; let creds: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "shelf-mnt-"));
  creds = await mkdtemp(join(tmpdir(), "shelf-crd-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(creds, { recursive: true, force: true });
});

const share = { host: "nas.local", share: "music", user: "pi", password: "hunter2" };

function build(runImpl = vi.fn(async () => ({ ok: true }))) {
  return { api: createMountServer({ root, credentialsDir: creds, runImpl }), runImpl };
}

describe("mounting", () => {
  it("mounts under the root it chose, not a path from outside", async () => {
    const { api, runImpl } = build();
    const result = await api.mount({ ...share, id: 7 });
    expect(result).toEqual({ ok: true, path: join(root, "7") });
    expect(runImpl.mock.calls[0]![1]).toContain(join(root, "7"));
  });

  // A password on a command line is readable by anything on the box, and one in /proc/mounts
  // is readable for as long as the mount lives.
  it("never puts the password on the command line", async () => {
    const { api, runImpl } = build();
    await api.mount({ ...share, id: 1 });
    expect(JSON.stringify(runImpl.mock.calls)).not.toContain("hunter2");
  });

  it("deletes the credentials file afterwards, even when the mount fails", async () => {
    const { api } = build(vi.fn(async () => ({ ok: false, error: "mount error(13)" })));
    await api.mount({ ...share, id: 1 });
    expect(await readdir(creds)).toEqual([]);
  });

  it("deletes the credentials file after a successful mount too", async () => {
    const { api } = build();
    await api.mount({ ...share, id: 1 });
    expect(await readdir(creds)).toEqual([]);
  });

  it("reports the reason a mount failed", async () => {
    const { api } = build(vi.fn(async () => ({ ok: false, error: "mount error(13): Permission denied" })));
    expect(await api.mount({ ...share, id: 1 }))
      .toEqual({ ok: false, error: "mount error(13): Permission denied" });
  });

  it("refuses a share that would not validate, without running anything", async () => {
    const { api, runImpl } = build();
    const result = await api.mount({ ...share, host: "-o", id: 1 });
    expect(result.ok).toBe(false);
    expect(runImpl).not.toHaveBeenCalled();
  });

  it("tracks what is mounted", async () => {
    const { api } = build();
    await api.mount({ ...share, id: 3 });
    expect(api.status().mounts).toEqual([{ id: 3, path: join(root, "3") }]);
    await api.unmount(3);
    expect(api.status().mounts).toEqual([]);
  });

  it("does not claim a failed mount is mounted", async () => {
    const { api } = build(vi.fn(async () => ({ ok: false, error: "no" })));
    await api.mount({ ...share, id: 3 });
    expect(api.status().mounts).toEqual([]);
  });

  // So someone finds out their password is wrong while they are still looking at the form.
  it("tests a share by mounting and letting go again", async () => {
    const { api, runImpl } = build();
    expect(await api.test(share)).toEqual({ ok: true });
    const commands = runImpl.mock.calls.map(([cmd]) => cmd);
    expect(commands).toEqual(["mount", "umount"]);
    expect(api.status().mounts).toEqual([]);
  });

  // A probe that will not unmount is still the live share: clearing its folder up must not reach
  // into it, or a test of the settings form deletes the music library.
  it("never deletes what is under a probe that would not unmount", async () => {
    const runImpl = vi.fn(async (cmd: string) => (cmd === "umount" ? { ok: false, error: "busy" } : { ok: true }));
    const api = createMountServer({ root, credentialsDir: creds, runImpl });
    const probe = join(root, "-1");
    await mkdir(probe, { recursive: true });
    await writeFile(join(probe, "album.flac"), "music");
    expect(await api.test(share)).toEqual({ ok: true });
    expect(await readdir(probe)).toEqual(["album.flac"]);
    expect(api.status().mounts).toEqual([{ id: -1, path: probe }]);
  });

  it("reports a test that failed without leaving anything mounted", async () => {
    const { api } = build(vi.fn(async () => ({ ok: false, error: "Permission denied" })));
    expect(await api.test(share)).toEqual({ ok: false, error: "Permission denied" });
    expect(api.status().mounts).toEqual([]);
  });

  describe("a mount that is listed but dead", () => {
    const nas = { id: 5, host: "nas.local", share: "music", user: "pi", password: "hunter2" };

    it("remounts a same-share mount that has gone dead rather than trusting it", async () => {
      const target = join(root, "5");
      const runImpl = vi.fn(async () => ({ ok: true }));
      const api = createMountServer({
        root, credentialsDir: creds, runImpl,
        // The share is present in /proc/mounts...
        readMounts: async () => `//nas.local/music ${target} cifs ro 0 0\n`,
        // ...but a read of it fails (EHOSTDOWN): the session is dead.
        probe: async () => false,
      });
      const res = await api.mount(nas);
      expect(res.ok).toBe(true);
      const commands = runImpl.mock.calls.map(([cmd]) => cmd);
      expect(commands).toContain("umount"); // the dead one is cleared
      expect(commands).toContain("mount"); // and a fresh mount made
    });

    it("leaves a same-share mount that is alive untouched", async () => {
      const target = join(root, "5");
      const runImpl = vi.fn(async () => ({ ok: true }));
      const api = createMountServer({
        root, credentialsDir: creds, runImpl,
        readMounts: async () => `//nas.local/music ${target} cifs ro 0 0\n`,
        probe: async () => true, // healthy
      });
      const res = await api.mount(nas);
      expect(res.ok).toBe(true);
      expect(runImpl).not.toHaveBeenCalled(); // nothing run: the live mount is trusted as-is
    });
  });
});

describe("whether a mount answers", () => {
  // shelf 2026-10-26: the sidecar recreated by a deploy found its share's old session dead,
  // and the plain read of it blocked for the kernel's 180 s before it could remount
  it("a hung read is a dead mount after the limit, not three minutes later", async () => {
    const t0 = Date.now();
    expect(await answersWithin(() => new Promise(() => {}), "/mnt/shelf/2", 20)).toBe(false);
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it("a read that lists is alive; one that fails is not", async () => {
    expect(await answersWithin(async () => ["Music"], "/mnt/shelf/2", 20)).toBe(true);
    expect(await answersWithin(async () => { throw new Error("EHOSTDOWN"); }, "/mnt/shelf/2", 20)).toBe(false);
  });
});

// At a stop the shares are let go while the network is still there: one left behind outlived its
// connection and held the power-off for systemd's 90 s unmount timeout (shelf, 2026-10-28). From
// /proc/mounts, not from memory, so a share mounted before a restart is let go too; and only ours.
describe("letting everything go at a stop", () => {
  it("unmounts every share under its root, including ones from before a restart", async () => {
    const runImpl = vi.fn(async () => ({ ok: true }));
    const mounts = [
      `//nas/music ${join(root, "2")} cifs ro 0 0`,
      `//nas/other ${join(root, "5")} cifs ro 0 0`,
      `/dev/sda1 /mnt/elsewhere ext4 rw 0 0`,
      `//nas/near ${root}-other/1 cifs ro 0 0`,
    ].join("\n");
    const api = createMountServer({ root, credentialsDir: creds, runImpl, readMounts: async () => mounts });
    await api.unmountAll();
    expect(runImpl.mock.calls.map((c) => (c as unknown as [string, string[]])[1])).toEqual([[join(root, "2")], [join(root, "5")]]);
  });

  it("detaches one that will not let go, rather than leaving it", async () => {
    const runImpl = vi.fn(async (_c: string, args: string[]) => ({ ok: args[0] === "-l" }));
    const api = createMountServer({ root, credentialsDir: creds, runImpl, readMounts: async () => `//nas/music ${join(root, "2")} cifs ro 0 0` });
    await api.unmountAll();
    expect(runImpl.mock.calls.map((c) => c[1])).toEqual([[join(root, "2")], ["-l", join(root, "2")]]);
  });
});
