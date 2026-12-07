// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { installPress, takePressed, tick } from "./press.js";

describe("the remote's taps", () => {
  it("remembers the button just tapped, once, so act can mark it busy", () => {
    installPress(document);
    const b = document.createElement("button");
    document.body.appendChild(b);
    b.click();
    expect(takePressed()).toBe(b);
    expect(takePressed()).toBeNull();
  });

  it("forgets a tap that was not followed by a call", () => {
    const b = document.createElement("button");
    document.body.appendChild(b);
    b.click();
    expect(takePressed(performance.now() + 5000)).toBeNull();
  });

  it("vibrates where the phone can (Android)", () => {
    const vibrate = vi.fn();
    tick({ vibrate } as unknown as Navigator, document);
    expect(vibrate).toHaveBeenCalledWith(8);
  });

  it("flips a hidden switch where it cannot (iPhone)", () => {
    tick({} as Navigator, document);
    const sw = document.querySelector<HTMLInputElement>("input[switch]");
    expect(sw).not.toBeNull();
    const before = sw!.checked;
    tick({} as Navigator, document);
    expect(sw!.checked).toBe(!before);
  });
});
