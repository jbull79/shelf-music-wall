import { describe, expect, it } from "vitest";
import { BROWSER_DESTINATION, currentLabel, describeDestination, worthShowing, type Destination } from "./destinations.js";

const browser: Destination = {
  id: "browser", kind: "browser", name: "This screen",
  detail: "The wall's own speakers", available: true, selected: true,
};
const kitchen: Destination = {
  id: "sonos:A", kind: "sonos", name: "Kitchen", detail: "Sonos One",
  available: true, selected: false,
};

describe("how a destination reads", () => {
  it("names a speaker by its room and its model", () => {
    const v = describeDestination(kitchen);
    expect(v.label).toBe("Kitchen");
    expect(v.sub).toBe("Sonos One");
    expect(v.disabled).toBe(false);
  });

  it("keeps the name of a speaker that is off, and says what is wrong", () => {
    // The person looking at this switched it off. Replacing its name with an id or dropping
    // it entirely would make a normal act look like a fault.
    const v = describeDestination({ ...kitchen, available: false });
    expect(v.label).toBe("Kitchen");
    expect(v.sub).toBe("Not responding");
    expect(v.disabled).toBe(true);
  });

  it("does not disable the speaker currently selected, even when it is quiet", () => {
    // Disabling the selected row would make it un-clickable while it is the thing you are on.
    expect(describeDestination({ ...kitchen, available: false, selected: true }).disabled).toBe(false);
  });

  describe("the button label", () => {
    it("says the room when the music is somewhere else", () => {
      expect(currentLabel([{ ...browser, selected: false }, { ...kitchen, selected: true }]))
        .toBe("Kitchen");
    });

    it("marks a chosen speaker that has gone quiet", () => {
      expect(currentLabel([{ ...kitchen, selected: true, available: false }]))
        .toBe("Kitchen (offline)");
    });

    it("falls back to the wall when nothing is chosen", () => {
      expect(currentLabel([])).toBe("This screen");
    });
  });

  it("is not worth showing when the wall is the only thing there is", () => {
    expect(worthShowing([browser])).toBe(false);
    expect(worthShowing([browser, kitchen])).toBe(true);
  });
});

/**
 * "This screen" has to mean the screen you are touching.
 *
 * It selects the browser sink, and the browser sink is one role held by whichever client
 * claimed it first -- so choosing it on an iPad played the music out of a laptop across the
 * room that happened to have the page open. The picker claims the role for this device when
 * this id is chosen, which is why the id has to be shared rather than typed twice.
 */
describe("the wall's own id", () => {
  it("matches the id the server uses, so the picker can recognise it", () => {
    expect(BROWSER_DESTINATION).toBe("browser");
    expect(browser.id).toBe(BROWSER_DESTINATION);
  });
});

/**
 * Bluetooth earns a warning where the choice is made. A2DP is lossy and audibly delayed --
 * fine for a kitchen speaker, wrong as the wall's main output -- and someone who discovers
 * that for themselves concludes the whole thing sounds bad.
 */
describe("a local output", () => {
  const bt: Destination = {
    id: "local:bluez_output.E4_5F_01_0F_52_67.1", kind: "local",
    name: "E4:5F:01:0F:52:67 (Bluetooth)", detail: "This machine",
    available: true, selected: false, caveat: "Bluetooth is lossy and slightly delayed",
  };

  it("shows the caveat rather than the device detail", () => {
    expect(describeDestination(bt).sub).toBe("Bluetooth is lossy and slightly delayed");
  });

  it("falls back to the detail where there is no caveat", () => {
    // The key is omitted rather than set to undefined: exactOptionalPropertyTypes draws that
    // distinction, and "absent" is what a sound card actually sends.
    const { caveat: _caveat, ...card } = { ...bt, name: "HiFiBerry" };
    expect(describeDestination(card).sub).toBe("This machine");
  });

  it("says why it is greyed, when it is not answering", () => {
    expect(describeDestination({ ...bt, available: false }).sub).toBe(bt.detail);
  });

  it("has an icon of its own, so a local output reads as neither the wall nor a Sonos", () => {
    const icons = new Set([
      describeDestination(bt).icon,
      describeDestination(browser).icon,
      describeDestination(kitchen).icon,
    ]);
    expect(icons.size).toBe(3);
  });
});

it("a greyed local output says why, not 'Not responding'", () => {
  const v = describeDestination({ id: "local:hifiberry", kind: "local", name: "HiFiBerry",
    detail: "Not fitted yet", available: false, selected: false });
  expect(v).toMatchObject({ sub: "Not fitted yet", disabled: true });
});
it("a connected Bluetooth speaker says so, ahead of its caveat", () => {
  const v = describeDestination({ id: "bluetooth:AA:BB:CC:DD:EE:FF", kind: "local", name: "Echo (Bluetooth)",
    detail: "Bluetooth", available: true, selected: true, connectable: true,
    caveat: "Bluetooth is lossy and slightly delayed" });
  expect(v.sub).toBe("Connected · Bluetooth is lossy and slightly delayed");
});
it("a paired speaker that is off can still be chosen", () => {
  const v = describeDestination({ id: "bluetooth:AA:BB:CC:DD:EE:FF", kind: "local", name: "Echo (Bluetooth)",
    detail: "Bluetooth", available: false, selected: false, connectable: true });
  expect(v).toMatchObject({ sub: "Not connected", disabled: false });
});
