import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import type { Station } from "../radioprovider/types.js";
import { createStations, isPlayableUrl, playableBearers } from "./stations.js";

let dir: string; let db: Database; let stations: ReturnType<typeof createStations>;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-stations-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  stations = createStations(db);
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

const station = (over: Partial<Station> = {}): Station => ({
  ref: "uuid-1", name: "Radio Test", genre: "talk", tags: ["talk", "news"],
  countryCode: "GB", region: "England", language: "english",
  homepage: "https://example.com", logoUrl: null, available: true,
  bearers: [{ kind: "ip", url: "https://stream.example/live", codec: "MP3", bitrate: 128000 }],
  ...over,
});

describe("kept stations", () => {
  it("keeps a station and reads it back whole", () => {
    const kept = stations.keep("radiobrowser", station());
    expect(kept.id).toBeGreaterThan(0);
    expect(kept).toMatchObject({
      provider: "radiobrowser", providerRef: "uuid-1", name: "Radio Test",
      genre: "talk", countryCode: "GB", available: true,
    });
    expect(kept.bearers).toEqual([
      { kind: "ip", url: "https://stream.example/live", codec: "MP3", bitrate: 128000 },
    ]);
    expect(stations.list()).toHaveLength(1);
  });

  // 007 kept the first tag and dropped everything else, which left the fold-out with no
  // material. All of this arrives in the same response we were already making.
  it("keeps the rest of what the directory said", () => {
    const kept = stations.keep("radiobrowser", station());
    expect(kept).toMatchObject({
      tags: ["talk", "news"], region: "England", language: "english",
      homepage: "https://example.com",
    });
    expect(stations.get(kept.id)).toMatchObject({ tags: ["talk", "news"], region: "England" });
  });

  it("survives a corrupt tags column the same way as bearers", () => {
    const kept = stations.keep("radiobrowser", station());
    db.prepare("UPDATE stations SET tags = 'not json' WHERE id = ?").run(kept.id);
    expect(stations.get(kept.id)!.tags).toEqual([]);
    expect(stations.get(kept.id)!.name).toBe("Radio Test");
  });

  // Tapping keep twice on the same directory entry is a thing people do. It should not put a
  // second identical spine on the shelf.
  it("keeping the same directory entry twice returns the first one", () => {
    const first = stations.keep("radiobrowser", station());
    const again = stations.keep("radiobrowser", station({ name: "Renamed since" }));
    expect(again.id).toBe(first.id);
    expect(again.name).toBe("Radio Test");
    expect(stations.list()).toHaveLength(1);
  });

  it("the same ref from a different provider is a different station", () => {
    stations.keep("radiobrowser", station());
    stations.keep("wrapi", station());
    expect(stations.list()).toHaveLength(2);
  });

  // A typed station has no directory entry, so there is nothing to compare and nothing to
  // deduplicate against.
  it("typed stations are never deduplicated", () => {
    stations.keep("manual", station(), { ref: null });
    stations.keep("manual", station(), { ref: null });
    expect(stations.list()).toHaveLength(2);
    expect(stations.list()[0]!.providerRef).toBeNull();
  });

  it("lists by name, case-insensitively", () => {
    stations.keep("radiobrowser", station({ ref: "b", name: "zebra fm" }));
    stations.keep("radiobrowser", station({ ref: "a", name: "Alpha FM" }));
    expect(stations.list().map((s) => s.name)).toEqual(["Alpha FM", "zebra fm"]);
  });

  it("forgets a station, and says whether there was one", () => {
    const kept = stations.keep("radiobrowser", station());
    expect(stations.forget(kept.id)).toBe(true);
    expect(stations.forget(kept.id)).toBe(false);
    expect(stations.list()).toEqual([]);
  });

  it("markPlayed stamps the row", () => {
    const kept = stations.keep("radiobrowser", station());
    expect(kept.lastPlayedAt).toBeNull();
    stations.markPlayed(kept.id);
    expect(stations.get(kept.id)!.lastPlayedAt).not.toBeNull();
  });

  describe("what may be stored as a bearer", () => {
    it.each(["file:///etc/passwd", "ftp://host/x", "javascript:alert(1)", "not a url", ""])(
      "refuses %s", (url) => {
        expect(isPlayableUrl(url)).toBe(false);
      });

    it.each(["http://stream.example/live", "https://stream.example/live"])(
      "allows %s", (url) => {
        expect(isPlayableUrl(url)).toBe(true);
      });

    // The check lives at the point bearers enter the database, so it holds whoever supplied
    // them -- a typed URL and a community-editable directory entry are both strangers' text.
    it("strips an unplayable bearer rather than storing it", () => {
      const kept = stations.keep("radiobrowser", station({
        bearers: [
          { kind: "ip", url: "file:///etc/passwd", codec: null, bitrate: null },
          { kind: "ip", url: "https://stream.example/live", codec: null, bitrate: null },
        ],
      }));
      expect(kept.bearers).toHaveLength(1);
      expect(kept.bearers[0]!.url).toBe("https://stream.example/live");
    });

    it("refuses a station left with nothing playable", () => {
      expect(() => stations.keep("radiobrowser", station({
        bearers: [{ kind: "ip", url: "file:///etc/passwd", codec: null, bitrate: null }],
      }))).toThrow(/no playable bearer/);
      expect(stations.list()).toEqual([]);
    });

    // A tuner is not an outbound connection, so the URL rule does not apply to it.
    it("leaves a DAB bearer alone", () => {
      const dab = [{ kind: "dab" as const, url: "12B/C4D1", codec: null, bitrate: null }];
      expect(playableBearers(dab)).toEqual(dab);
    });
  });

  describe("telling the directory what is played", () => {
    it("is off until asked for", () => {
      expect(stations.reportsPlays()).toBe(false);
    });

    it("is on once the setting says so", () => {
      db.prepare("UPDATE settings SET value = '1' WHERE key = 'radio_report_plays'").run();
      expect(stations.reportsPlays()).toBe(true);
    });
  });

  it("survives a corrupt bearers column rather than taking the shelf down", () => {
    const kept = stations.keep("radiobrowser", station());
    db.prepare("UPDATE stations SET bearers = 'half a json' WHERE id = ?").run(kept.id);
    expect(stations.get(kept.id)!.bearers).toEqual([]);
    expect(stations.list()).toHaveLength(1);
  });
});
