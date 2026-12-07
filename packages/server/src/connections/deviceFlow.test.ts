import { describe, expect, it, vi } from "vitest";
import { pollDeviceToken, refreshTokens, startDeviceAuth, type DeviceFlowConfig } from "./deviceFlow.js";

const cfg = (fetchImpl: typeof fetch): DeviceFlowConfig => ({
  deviceAuthUrl: "https://auth.example/device",
  tokenUrl: "https://auth.example/token",
  clientId: "cid",
  clientSecret: "secret",
  scope: "r_usr",
  fetchImpl,
});

const jsonRes = (status: number, body: unknown): Response =>
  ({ status, ok: status >= 200 && status < 300, json: async () => body }) as unknown as Response;

describe("device authorization", () => {
  it("requests a device code and returns the user's instructions", async () => {
    const fetchImpl = vi.fn(async () => jsonRes(200, {
      device_code: "dc", user_code: "WXYZ", verification_uri: "https://link.example",
      verification_uri_complete: "https://link.example/WXYZ", expires_in: 300, interval: 5,
    }));
    const auth = await startDeviceAuth(cfg(fetchImpl as unknown as typeof fetch), 1000);
    expect(auth).toEqual({
      deviceCode: "dc", userCode: "WXYZ", verificationUri: "https://link.example",
      verificationUriComplete: "https://link.example/WXYZ", intervalMs: 5000, expiresAt: 301_000,
    });
    expect(fetchImpl.mock.calls[0]![0]).toBe("https://auth.example/device");
    expect(String((fetchImpl.mock.calls[0]![1] as RequestInit).body)).toContain("client_id=cid");
  });

  it("defaults the poll interval to 5s when the server omits it", async () => {
    const fetchImpl = vi.fn(async () => jsonRes(200, {
      device_code: "dc", user_code: "W", verification_uri: "u", expires_in: 300,
    }));
    const auth = await startDeviceAuth(cfg(fetchImpl as unknown as typeof fetch), 0);
    expect(auth.intervalMs).toBe(5000);
  });
});

describe("polling for the token", () => {
  it("reports pending while the user has not finished", async () => {
    const fetchImpl = vi.fn(async () => jsonRes(400, { error: "authorization_pending" }));
    expect(await pollDeviceToken(cfg(fetchImpl as unknown as typeof fetch), "dc", 0)).toEqual({ kind: "pending" });
  });

  it("asks to back off on slow_down", async () => {
    const fetchImpl = vi.fn(async () => jsonRes(400, { error: "slow_down" }));
    expect(await pollDeviceToken(cfg(fetchImpl as unknown as typeof fetch), "dc", 0)).toEqual({ kind: "slow_down" });
  });

  it("reports denial when the user refuses", async () => {
    const fetchImpl = vi.fn(async () => jsonRes(400, { error: "access_denied" }));
    expect(await pollDeviceToken(cfg(fetchImpl as unknown as typeof fetch), "dc", 0)).toEqual({ kind: "denied" });
  });

  it("hands back tokens with an absolute expiry once authorized", async () => {
    const fetchImpl = vi.fn(async () => jsonRes(200, {
      access_token: "acc", refresh_token: "ref", expires_in: 3600,
    }));
    expect(await pollDeviceToken(cfg(fetchImpl as unknown as typeof fetch), "dc", 1000)).toEqual({
      kind: "ok", tokens: { accessToken: "acc", refreshToken: "ref", expiresAt: 3_601_000 },
    });
  });
});

describe("refreshing", () => {
  it("exchanges a refresh token for a new access token with an absolute expiry", async () => {
    const fetchImpl = vi.fn(async () => jsonRes(200, {
      access_token: "acc2", refresh_token: "ref2", expires_in: 3600,
    }));
    expect(await refreshTokens(cfg(fetchImpl as unknown as typeof fetch), "old-ref", 1000)).toEqual({
      accessToken: "acc2", refreshToken: "ref2", expiresAt: 3_601_000,
    });
  });

  it("keeps the old refresh token when the server does not rotate it", async () => {
    const fetchImpl = vi.fn(async () => jsonRes(200, { access_token: "acc2", expires_in: 3600 }));
    const t = await refreshTokens(cfg(fetchImpl as unknown as typeof fetch), "old-ref", 0);
    expect(t.refreshToken).toBe("old-ref");
  });
});
