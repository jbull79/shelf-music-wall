import { afterEach, describe, expect, it } from "vitest";
import { buildServer } from "../index.js";

let app: ReturnType<typeof buildServer>;
afterEach(async () => { await app?.close(); });

describe("/api/version", () => {
  /**
   * The build identity -- the git commit the image was built from -- shown in the native wall's
   * Settings so anyone can see what is running and map it straight to `shelf update sha-<x>`.
   * The kiosk surface serves no files any more, so this stands on its own.
   */
  it("reports the build with no web root at all", async () => {
    app = buildServer({ version: "abc1234" });
    const res = await app.inject({ url: "/api/version" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ build: "abc1234", version: "abc1234" });
  });

  it("says 'dev' when no build was stamped in, rather than an empty string", async () => {
    app = buildServer({});
    expect((await app.inject({ url: "/api/version" })).json().build).toBe("dev");
  });
});

describe("the kiosk surface", () => {
  it("serves no wall page: the native wall talks to the API only", async () => {
    app = buildServer({ version: "abc1234" });
    expect((await app.inject({ url: "/" })).statusCode).toBe(404);
    expect((await app.inject({ url: "/index.html" })).statusCode).toBe(404);
  });
});
