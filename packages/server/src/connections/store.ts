import type { Database } from "../db/index.js";
import type { SecretBox } from "../storage/secretbox.js";

/** OAuth tokens for a streaming service. Held plaintext only in memory; sealed at rest. */
export interface OAuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;   // epoch ms
}

/** What the UI is allowed to see about a connection: never the tokens. */
export interface ConnectionStatus {
  service: string;
  connected: boolean;
  account: string | null;
  connectedAt: number | null;
}

export interface Connections {
  /** Store (encrypted) the tokens for a service, with an optional display account name. Upserts. */
  connect(service: string, tokens: OAuthTokens, account: string | null, now: number): void;
  /** The decrypted tokens, or null when the service is not connected. */
  tokens(service: string): OAuthTokens | null;
  /** Whether a service has tokens stored. Never opens the blob -- this is the shelf's gate. */
  isConnected(service: string): boolean;
  /** Public status: connected + account only, never the tokens. */
  status(service: string): ConnectionStatus;
  /** Forget a service entirely. */
  disconnect(service: string): void;
}

/**
 * The connected-streaming-accounts store.
 *
 * A service's shelf appears only when it is connected, and "connected" means exactly "has a row
 * here". Tokens go in through `connect` and come back only through `tokens`, sealed by the same
 * SecretBox as the NAS password (013); the raw column is never plaintext. `status` is the safe
 * projection for the API and the settings UI.
 */
export function createConnections(db: Database, box: SecretBox): Connections {
  const upsert = db.prepare(
    "INSERT INTO connections (service, token_blob, account, connected_at) VALUES (?, ?, ?, ?) " +
    "ON CONFLICT(service) DO UPDATE SET token_blob = excluded.token_blob, " +
    "account = excluded.account, connected_at = excluded.connected_at",
  );
  const rowStmt = db.prepare("SELECT token_blob, account, connected_at FROM connections WHERE service = ?");
  const existsStmt = db.prepare("SELECT 1 FROM connections WHERE service = ?");
  const delStmt = db.prepare("DELETE FROM connections WHERE service = ?");

  return {
    connect(service, tokens, account, now) {
      upsert.run(service, box.seal(JSON.stringify(tokens)), account, now);
    },
    tokens(service) {
      const r = rowStmt.get(service) as { token_blob: string } | undefined;
      if (r === undefined) return null;
      return JSON.parse(box.open(r.token_blob)) as OAuthTokens;
    },
    isConnected(service) {
      return existsStmt.get(service) !== undefined;
    },
    status(service) {
      const r = rowStmt.get(service) as { account: string | null; connected_at: number } | undefined;
      return r === undefined
        ? { service, connected: false, account: null, connectedAt: null }
        : { service, connected: true, account: r.account, connectedAt: r.connected_at };
    },
    disconnect(service) {
      delStmt.run(service);
    },
  };
}
