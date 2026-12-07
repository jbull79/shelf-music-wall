import { randomUUID } from "node:crypto";
import type { Database } from "../db/index.js";
import { hashToken, mintDeviceToken, verifyToken } from "./pairing.js";

/** A paired companion device. Never carries token material. */
export interface Device {
  id: string;
  name: string;
  pairedAt: number;
  lastSeen: number | null;
}

interface Row {
  id: string; name: string; token_hash: string; paired_at: number; last_seen: number | null;
}

const toDevice = (r: Row): Device => ({
  id: r.id, name: r.name, pairedAt: r.paired_at, lastSeen: r.last_seen,
});

export interface DeviceStore {
  /** Mint a token for a new device, store only its hash, return the raw token ONCE. */
  add(name: string, now: number): { device: Device; token: string };
  /** The device holding this token, or null. Constant-time over all rows (see verifyToken). */
  verify(presented: string): Device | null;
  /** Record that a device was just seen. */
  touch(id: string, now: number): void;
  /** Paired devices, newest first. Never their tokens. */
  list(): Device[];
  /** Remove a device; its token dies at once. True if a row went. */
  revoke(id: string): boolean;
}

export function createDeviceStore(db: Database): DeviceStore {
  const ins = db.prepare(
    "INSERT INTO devices (id, name, token_hash, paired_at, last_seen) VALUES (?, ?, ?, ?, NULL)",
  );
  const all = db.prepare("SELECT id, name, token_hash, paired_at, last_seen FROM devices ORDER BY paired_at DESC");
  const touchStmt = db.prepare("UPDATE devices SET last_seen = ? WHERE id = ?");
  const delStmt = db.prepare("DELETE FROM devices WHERE id = ?");

  return {
    add(name, now) {
      const id = randomUUID();
      const { token, tokenHash } = mintDeviceToken();
      ins.run(id, name, tokenHash, now);
      return { device: { id, name, pairedAt: now, lastSeen: null }, token };
    },
    verify(presented) {
      const rows = all.all() as Row[];
      const match = verifyToken(rows.map((r) => ({ ...r, tokenHash: r.token_hash })), presented);
      return match ? toDevice(match) : null;
    },
    touch(id, now) { touchStmt.run(now, id); },
    list() { return (all.all() as Row[]).map(toDevice); },
    revoke(id) { return delStmt.run(id).changes > 0; },
  };
}
