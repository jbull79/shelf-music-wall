import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Database } from "../db/index.js";
import { createSecretBox } from "../storage/secretbox.js";
import { createConnections, type Connections, type OAuthTokens } from "./store.js";

let dir: string; let db: Database; let conns: Connections;
const tokens: OAuthTokens = { accessToken: "acc-123", refreshToken: "ref-456", expiresAt: 5000 };

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shelf-conn-"));
  db = openDb(join(dir, "t.db"));
  migrate(db, { dir: new URL("../db/migrations", import.meta.url).pathname });
  conns = createConnections(db, createSecretBox(randomBytes(32)));
});
afterEach(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });

describe("streaming connections", () => {
  it("is not connected until tokens are stored", () => {
    expect(conns.isConnected("tidal")).toBe(false);
    expect(conns.tokens("tidal")).toBeNull();
    expect(conns.status("tidal")).toEqual({ service: "tidal", connected: false, account: null, connectedAt: null });
  });

  it("round-trips the tokens once connected", () => {
    conns.connect("tidal", tokens, "pi@example.com", 1000);
    expect(conns.isConnected("tidal")).toBe(true);
    expect(conns.tokens("tidal")).toEqual(tokens);
  });

  it("stores the tokens encrypted, not in the clear", () => {
    conns.connect("tidal", tokens, null, 1000);
    const raw = db.prepare("SELECT token_blob FROM connections WHERE service = ?").get("tidal") as { token_blob: string };
    expect(raw.token_blob).not.toContain("acc-123");
    expect(raw.token_blob).not.toContain("ref-456");
  });

  it("reports the account and connected time in status, never the tokens", () => {
    conns.connect("tidal", tokens, "pi@example.com", 1234);
    const s = conns.status("tidal") as unknown as Record<string, unknown>;
    expect(s).toEqual({ service: "tidal", connected: true, account: "pi@example.com", connectedAt: 1234 });
    expect(JSON.stringify(s)).not.toContain("acc-123");
  });

  it("reconnecting replaces the tokens without adding a second row", () => {
    conns.connect("tidal", tokens, null, 1000);
    conns.connect("tidal", { accessToken: "new", refreshToken: "new-r", expiresAt: 9 }, "pi", 2000);
    expect(conns.tokens("tidal")).toEqual({ accessToken: "new", refreshToken: "new-r", expiresAt: 9 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM connections").get()).toEqual({ n: 1 });
  });

  it("disconnecting forgets everything for that service", () => {
    conns.connect("tidal", tokens, "pi", 1000);
    conns.disconnect("tidal");
    expect(conns.isConnected("tidal")).toBe(false);
    expect(conns.tokens("tidal")).toBeNull();
  });
});
