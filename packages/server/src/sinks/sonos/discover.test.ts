import { describe, expect, it } from "vitest";
import { hostOf, locationOf, parseDescription } from "./discover.js";

// A real reply, as captured from the Kitchen Sonos One on 2026-09-04.
const SSDP_REPLY = [
  "HTTP/1.1 200 OK",
  "CACHE-CONTROL: max-age = 1800",
  "EXT:",
  "LOCATION: http://192.168.1.33:1400/xml/device_description.xml",
  "SERVER: Linux UPnP/1.0 Sonos/84.1-53090",
  "ST: urn:schemas-upnp-org:device:ZonePlayer:1",
  "USN: uuid:RINCON_7828CAF35FD001400::urn:schemas-upnp-org:device:ZonePlayer:1",
  "", "",
].join("\r\n");

const DESCRIPTION = `<?xml version="1.0"?><root><device>
  <deviceType>urn:schemas-upnp-org:device:ZonePlayer:1</deviceType>
  <friendlyName>192.168.1.33 - Sonos One - RINCON_7828CAF35FD001400</friendlyName>
  <roomName>Kitchen</roomName>
  <modelName>Sonos One</modelName>
  <modelNumber>S18</modelNumber>
  <UDN>uuid:RINCON_7828CAF35FD001400</UDN>
</device></root>`;

describe("ssdp reply", () => {
  it("finds the LOCATION header whatever its case", () => {
    expect(locationOf(SSDP_REPLY)).toBe("http://192.168.1.33:1400/xml/device_description.xml");
    expect(locationOf("HTTP/1.1 200 OK\r\nlocation: http://a/b\r\n\r\n")).toBe("http://a/b");
  });

  it("returns null when there is none", () => {
    expect(locationOf("HTTP/1.1 200 OK\r\nEXT:\r\n\r\n")).toBeNull();
  });

  it("takes the host out of the location", () => {
    expect(hostOf("http://192.168.1.33:1400/xml/device_description.xml")).toBe("192.168.1.33");
    expect(hostOf("not a url")).toBeNull();
  });
});

describe("device description", () => {
  it("reads the room, which is the only name a person recognises", () => {
    expect(parseDescription(DESCRIPTION)).toEqual({
      room: "Kitchen",
      model: "Sonos One",
      uuid: "RINCON_7828CAF35FD001400",
    });
  });

  it("strips the uuid: prefix so the id matches what Sonos calls itself", () => {
    expect(parseDescription(DESCRIPTION)!.uuid).not.toContain("uuid:");
  });

  it("is null for a description that is not a zone player", () => {
    expect(parseDescription("<root><device><modelName>Printer</modelName></device></root>"))
      .toBeNull();
  });

  it("falls back rather than throwing when the model is missing", () => {
    expect(parseDescription("<root><roomName>Study</roomName></root>"))
      .toMatchObject({ room: "Study", model: "Sonos" });
  });
});
