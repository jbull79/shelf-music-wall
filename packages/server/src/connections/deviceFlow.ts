import type { OAuthTokens } from "./store.js";

/**
 * OAuth 2.0 Device Authorization Grant (RFC 8628) — the headless-friendly "enter this code on your
 * phone" flow, used to connect a streaming account without typing a password into Shelf.
 *
 * The flow itself is standard and fully tested here. What is NOT settled until it meets the real
 * service is the Tidal-specific detail: the exact endpoint URLs, whether the client secret goes in
 * a Basic header or the body, the scope string, and the precise field names. Those live in the
 * config, so the first real run is a reconciliation of config values, not a rewrite of this logic.
 */
export interface DeviceFlowConfig {
  deviceAuthUrl: string;
  tokenUrl: string;
  clientId: string;
  clientSecret?: string;
  scope?: string;
  fetchImpl?: typeof fetch;
}

export interface DeviceAuth {
  deviceCode: string;                 // secret, polled by the server; never shown to the user
  userCode: string;                   // what the person types on the verification page
  verificationUri: string;            // where they type it
  verificationUriComplete?: string;   // the same, with the code embedded (for a QR)
  intervalMs: number;                 // minimum gap between polls
  expiresAt: number;                  // epoch ms after which the device code is dead
}

export type PollResult =
  | { kind: "ok"; tokens: OAuthTokens }
  | { kind: "pending" }
  | { kind: "slow_down" }
  | { kind: "denied" }
  | { kind: "expired" }
  | { kind: "error"; message: string };

const DEVICE_CODE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

function form(fields: Record<string, string | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) p.set(k, v);
  return p.toString();
}

function headers(cfg: DeviceFlowConfig): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/x-www-form-urlencoded" };
  if (cfg.clientSecret !== undefined) {
    h.authorization = "Basic " + Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString("base64");
  }
  return h;
}

function tokensFrom(b: Record<string, unknown>, now: number, fallbackRefresh: string): OAuthTokens {
  return {
    accessToken: String(b.access_token),
    // Not every server rotates the refresh token; keep the one we have when it does not.
    refreshToken: b.refresh_token !== undefined ? String(b.refresh_token) : fallbackRefresh,
    expiresAt: now + Number(b.expires_in) * 1000,
  };
}

/** Step 1: ask for a device code and the instructions to show the person. */
export async function startDeviceAuth(cfg: DeviceFlowConfig, now: number): Promise<DeviceAuth> {
  const doFetch = cfg.fetchImpl ?? fetch;
  const res = await doFetch(cfg.deviceAuthUrl, {
    method: "POST", headers: headers(cfg),
    body: form({ client_id: cfg.clientId, scope: cfg.scope }),
  });
  const b = await res.json() as {
    device_code: string; user_code: string; verification_uri: string;
    verification_uri_complete?: string; expires_in: number; interval?: number;
  };
  return {
    deviceCode: b.device_code,
    userCode: b.user_code,
    verificationUri: b.verification_uri,
    ...(b.verification_uri_complete !== undefined ? { verificationUriComplete: b.verification_uri_complete } : {}),
    intervalMs: (b.interval ?? 5) * 1000,
    expiresAt: now + b.expires_in * 1000,
  };
}

/** Step 2: poll for the token. The RFC's error codes map to the states a caller must handle. */
export async function pollDeviceToken(cfg: DeviceFlowConfig, deviceCode: string, now: number): Promise<PollResult> {
  const doFetch = cfg.fetchImpl ?? fetch;
  const res = await doFetch(cfg.tokenUrl, {
    method: "POST", headers: headers(cfg),
    body: form({ grant_type: DEVICE_CODE_GRANT, device_code: deviceCode, client_id: cfg.clientId }),
  });
  const b = await res.json() as Record<string, unknown>;
  if (res.ok) return { kind: "ok", tokens: tokensFrom(b, now, "") };
  switch (b.error) {
    case "authorization_pending": return { kind: "pending" };
    case "slow_down": return { kind: "slow_down" };
    case "access_denied": return { kind: "denied" };
    case "expired_token": return { kind: "expired" };
    default: return { kind: "error", message: String(b.error ?? `HTTP ${res.status}`) };
  }
}

/** Later: trade a refresh token for a fresh access token before it expires. */
export async function refreshTokens(cfg: DeviceFlowConfig, refreshToken: string, now: number): Promise<OAuthTokens> {
  const doFetch = cfg.fetchImpl ?? fetch;
  const res = await doFetch(cfg.tokenUrl, {
    method: "POST", headers: headers(cfg),
    body: form({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: cfg.clientId }),
  });
  const b = await res.json() as Record<string, unknown>;
  if (!res.ok) throw new Error(`token refresh failed: ${String(b.error ?? res.status)}`);
  return tokensFrom(b, now, refreshToken);
}
