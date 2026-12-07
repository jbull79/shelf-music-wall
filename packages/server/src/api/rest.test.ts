import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { registerRestRoutes } from "./rest.js";
import type { Weather } from "../weather/weather.js";

const weather = (): Weather => ({
  place: () => ({ lat: 52.95, lon: -1.16, name: "Nottingham", source: "guess" }),
  guessPlace: vi.fn(async () => null),
  searchPlaces: vi.fn(async () => []),
  choosePlace: vi.fn(),
  current: async () => ({ at: "2026-10-07T09:00", tempC: 12, code: 63, windKph: 10, aqi: 25, pm25: 4 }),
});

describe("the resting wall's routes", () => {
  it("serves the weather in words as well as numbers", async () => {
    const app = Fastify(); registerRestRoutes(app, { weather: weather() });
    const res = await app.inject({ url: "/api/weather" });
    expect(res.json().reading).toMatchObject({ tempC: 12, word: "Rain", icon: "rain", aqiBand: "Fair" });
    expect(res.json().place.name).toBe("Nottingham");
  });

  it("takes a chosen place only within the globe and with a name", async () => {
    const w = weather(); const app = Fastify(); registerRestRoutes(app, { weather: w });
    expect((await app.inject({ method: "PUT", url: "/api/weather/place", payload: { lat: 91, lon: 0, name: "x" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: "/api/weather/place", payload: { lat: 51.5, lon: -0.13, name: "London" } })).statusCode).toBe(200);
    expect(w.choosePlace).toHaveBeenCalledWith({ lat: 51.5, lon: -0.13, name: "London", source: "chosen" });
  });

  it("switches the display through the host, and 404s where there is no host bridge", async () => {
    const power = vi.fn();
    const app = Fastify(); registerRestRoutes(app, { onDisplayPower: power });
    expect((await app.inject({ method: "POST", url: "/api/display/power", payload: { on: false } })).statusCode).toBe(202);
    expect(power).toHaveBeenCalledWith(false);
    const bare = Fastify(); registerRestRoutes(bare, {});
    expect((await bare.inject({ method: "POST", url: "/api/display/power", payload: { on: false } })).statusCode).toBe(404);
    expect((await bare.inject({ url: "/api/weather" })).statusCode).toBe(404);
  });
});
