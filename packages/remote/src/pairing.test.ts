import { describe, expect, it } from "vitest";
import { codeFromInput, deviceName, nonceFromHash } from "./pairing.js";

describe("nonceFromHash", () => {
  it("reads a hex nonce out of the fragment", () => {
    expect(nonceFromHash("#0a1b2c3d4e5f6071")).toBe("0a1b2c3d4e5f6071");
  });
  it("tolerates a missing leading hash", () => {
    expect(nonceFromHash("0a1b2c3d")).toBe("0a1b2c3d");
  });
  it("rejects an empty fragment", () => {
    expect(nonceFromHash("")).toBeNull();
    expect(nonceFromHash("#")).toBeNull();
  });
  it("rejects non-hex junk (e.g. a router-injected fragment)", () => {
    expect(nonceFromHash("#not a nonce!")).toBeNull();
  });
});

describe("codeFromInput", () => {
  it("takes the six digits whatever spacing or dashes were typed", () => {
    expect(codeFromInput("123 456")).toBe("123456");
    expect(codeFromInput(" 123-456 ")).toBe("123456");
  });
  it("is null until there are exactly six digits", () => {
    expect(codeFromInput("12345")).toBeNull();
    expect(codeFromInput("1234567")).toBeNull();
    expect(codeFromInput("")).toBeNull();
  });
});

describe("deviceName", () => {
  it("names phones and tablets the way their owner would", () => {
    expect(deviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 27_2_0 like Mac OS X) AppleWebKit/605.1.15")).toBe("iPhone");
    expect(deviceName("Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)")).toBe("iPad");
    expect(deviceName("Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36")).toBe("Android phone");
    expect(deviceName("Mozilla/5.0 (Linux; Android 14; SM-X710) Safari/537.36")).toBe("Android tablet");
    expect(deviceName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("Mac");
    expect(deviceName("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("Windows PC");
  });
  it("falls back to something plain rather than the raw string", () => {
    expect(deviceName("curl/8.0")).toBe("Paired device");
  });
});

