import { afterEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../index.js";

let app: ReturnType<typeof buildServer>;
afterEach(async () => { await app?.close(); });

describe("POST /api/catalog/repair", () => {
  it("runs a repair and returns what it recovered", async () => {
    const repair = vi.fn(async () => ({
      recovered: 37, stillMissing: 3, waitedForScan: true, scanStalled: false,
    }));
    app = buildServer({ repair });
    const res = await app.inject({ method: "POST", url: "/api/catalog/repair" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ recovered: 37, stillMissing: 3, waitedForScan: true, scanStalled: false });
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it("is absent where nothing can repair", async () => {
    app = buildServer({});
    expect((await app.inject({ method: "POST", url: "/api/catalog/repair" })).statusCode).toBe(404);
  });
});
