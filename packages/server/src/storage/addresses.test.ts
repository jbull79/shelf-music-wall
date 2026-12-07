import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { createShareAddresses } from "./addresses.js";
import type { MountClient } from "./client.js";
import { createSecretBox } from "./secretbox.js";
import { createSources, hostInUse } from "./sources.js";

const HOME = "192.168.1.200";
const TAILSCALE = "100.64.0.10";

let dir: string; let db: Database;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-addr-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

/** A NAS share with both addresses, the password stored as it is after a first successful mount. */
function setup(opts: { down?: Set<string>; canMoveBack?: () => boolean } = {}) {
  const sources = createSources(db);
  const secretBox = createSecretBox(Buffer.alloc(32, 7));
  const s = sources.addSmb({ label: "Nas", host: HOME, share: "Media", user: "media", subpath: "Music" });
  sources.setSecret(s.id, secretBox.seal("pw"));
  sources.setAltHost(s.id, TAILSCALE);
  const down = opts.down ?? new Set<string>();
  const mounted: string[] = [];
  const mount = {
    mount: vi.fn(async (req: { host: string; password: string }) => {
      if (down.has(req.host)) return { ok: false, error: `${req.host} did not answer` };
      mounted.push(`${req.host}:${req.password}`);
      return { ok: true };
    }),
  } as unknown as MountClient;
  const addresses = createShareAddresses({
    sources, mount, secretBox, answers: async (h) => !down.has(h), log: () => {},
    ...(opts.canMoveBack ? { canMoveBack: opts.canMoveBack } : {}),
  });
  const share = () => sources.get(s.id)!;
  return { sources, addresses, id: s.id, share, down, mounted };
}

describe("a share with two addresses", () => {
  it("connects by the chosen address, with the stored password", async () => {
    const { addresses, id, share, mounted } = setup();
    expect(await addresses.connect(id)).toEqual({ ok: true });
    expect(mounted).toEqual([`${HOME}:pw`]);
    expect(share()).toMatchObject({ smbOnAlt: false, state: "connected" });
  });

  it("comes up by the other address when the chosen one does not answer (boot, Reconnect)", async () => {
    const { addresses, id, share } = setup({ down: new Set([HOME]) });
    expect((await addresses.connect(id)).ok).toBe(true);
    expect(share()).toMatchObject({ smbPreferAlt: false, smbOnAlt: true });
    expect(hostInUse(share())).toBe(TAILSCALE);
  });

  it("switches from Settings, and remembers the choice", async () => {
    const { addresses, id, share } = setup();
    await addresses.connect(id);
    expect(await addresses.choose(id, true)).toEqual({ ok: true, onAlt: true });
    expect(share()).toMatchObject({ smbPreferAlt: true, smbOnAlt: true, state: "connected" });
  });

  it("puts it back and keeps the old choice when the switch cannot connect", async () => {
    const { addresses, id, share, down, mounted } = setup();
    await addresses.connect(id);
    down.add(TAILSCALE);
    const r = await addresses.choose(id, true);
    expect(r).toMatchObject({ ok: false, onAlt: false });
    expect(r.error).toMatch(/did not answer/);
    expect(share()).toMatchObject({ smbPreferAlt: false, smbOnAlt: false, state: "connected" });
    expect(mounted.at(-1)).toBe(`${HOME}:pw`);   // remounted where it was
  });

  it("moves to the other address once the one in use has stopped answering twice", async () => {
    const { addresses, id, share, down } = setup();
    await addresses.connect(id);
    down.add(HOME);
    await addresses.watch();
    expect(share().smbOnAlt).toBe(false);          // one blip is not enough
    await addresses.watch();
    expect(share()).toMatchObject({ smbOnAlt: true, smbPreferAlt: false, state: "connected" });
  });

  it("stays put when neither address answers", async () => {
    const { addresses, id, share, down, mounted } = setup();
    await addresses.connect(id);
    down.add(HOME); down.add(TAILSCALE);
    await addresses.watch(); await addresses.watch();
    expect(share().smbOnAlt).toBe(false);
    expect(mounted).toHaveLength(1);
  });

  it("moves back to the chosen address when it returns -- but not while music is playing", async () => {
    let playing = true;
    const { addresses, id, share, down } = setup({ down: new Set([HOME]), canMoveBack: () => !playing });
    await addresses.connect(id);                   // came up on Tailscale
    down.delete(HOME);
    await addresses.watch();
    expect(share().smbOnAlt).toBe(true);           // playing: stays where it is
    playing = false;
    await addresses.watch();
    expect(share().smbOnAlt).toBe(false);          // quiet: back on the home network
  });

  it("forgets the choice when the second address is removed", () => {
    const { sources, id, share } = setup();
    sources.setPreferAlt(id, true); sources.setOnAlt(id, true);
    sources.setAltHost(id, null);
    expect(share()).toMatchObject({ smbHostAlt: null, smbPreferAlt: false, smbOnAlt: false });
    expect(hostInUse(share())).toBe(HOME);
  });

  it("leaves a share with one address alone", async () => {
    const { sources, addresses, id, down, mounted } = setup();
    sources.setAltHost(id, null);
    down.add(HOME);
    await addresses.watch(); await addresses.watch();
    expect(mounted).toEqual([]);
  });
});
