import { describe, expect, it, vi } from "vitest";
import { openStationStream } from "./proxy.js";
import type { IcyMetadata } from "./icy.js";

function block(text: string): Buffer {
  const body = Buffer.from(text, "utf8");
  const padded = Math.ceil(body.length / 16) * 16;
  const out = Buffer.alloc(padded + 1);
  out[0] = padded / 16;
  body.copy(out, 1);
  return out;
}

const audio = (n: number, fill = 0xaa): Buffer => Buffer.alloc(n, fill);

/** A station: some headers and a body delivered in whatever chunks we choose. */
function station(opts: { headers?: Record<string, string>; chunks?: Buffer[]; status?: number }) {
  const headers = new Map(Object.entries(opts.headers ?? {}));
  const bodyText = Buffer.concat(opts.chunks ?? []).toString("utf8");
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of opts.chunks ?? []) controller.enqueue(new Uint8Array(c));
      controller.close();
    },
  });
  return (async () => ({
    ok: (opts.status ?? 200) < 400,
    status: opts.status ?? 200,
    body: (opts.status ?? 200) < 400 ? body : null,
    headers: { get: (n: string) => headers.get(n.toLowerCase()) ?? null },
    text: async () => bodyText,
  })) as unknown as typeof fetch;
}

const drain = async (stream: NodeJS.ReadableStream): Promise<Buffer> => {
  const parts: Buffer[] = [];
  for await (const c of stream) parts.push(c as Buffer);
  return Buffer.concat(parts);
};

describe("proxying a station", () => {
  it("asks for metadata, which is the whole point", async () => {
    const fetchImpl = vi.fn(station({ headers: { "icy-metaint": "10" }, chunks: [audio(10)] }));
    const s = await openStationStream({
      url: "https://stream.example/live", onTitle: () => {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const init = fetchImpl.mock.calls[0]![1] as RequestInit;
    expect((init.headers as Record<string, string>)["icy-metadata"]).toBe("1");
    s.close();
  });

  it("hands back audio with the metadata taken out", async () => {
    const s = await openStationStream({
      url: "https://stream.example/live",
      onTitle: () => {},
      fetchImpl: station({
        headers: { "icy-metaint": "8", "content-type": "audio/mpeg" },
        chunks: [Buffer.concat([audio(8), block("StreamTitle='Nude';"), audio(8)])],
      }),
    });
    const out = await drain(s.audio);
    expect(out).toHaveLength(16);
    expect(out.every((b) => b === 0xaa)).toBe(true);
    expect(s.contentType).toBe("audio/mpeg");
  });

  it("reports every title the station announces", async () => {
    const seen: IcyMetadata[] = [];
    const s = await openStationStream({
      url: "https://stream.example/live",
      onTitle: (m) => seen.push(m),
      fetchImpl: station({
        headers: { "icy-metaint": "8" },
        chunks: [
          Buffer.concat([audio(8), block("StreamTitle='First';")]),
          Buffer.concat([audio(8), block("StreamTitle='Second';")]),
        ],
      }),
    });
    await drain(s.audio);
    expect(seen.map((m) => m.streamTitle)).toEqual(["First", "Second"]);
  });

  // Chunk boundaries are the socket's business, not the format's.
  it("reads a title split across two chunks", async () => {
    const seen: IcyMetadata[] = [];
    const whole = Buffer.concat([audio(8), block("StreamTitle='Split Across';"), audio(8)]);
    const s = await openStationStream({
      url: "https://stream.example/live",
      onTitle: (m) => seen.push(m),
      fetchImpl: station({
        headers: { "icy-metaint": "8" },
        chunks: [whole.subarray(0, 12), whole.subarray(12)],
      }),
    });
    await drain(s.audio);
    expect(seen.map((m) => m.streamTitle)).toEqual(["Split Across"]);
  });

  it("reads what the station says about itself", async () => {
    const s = await openStationStream({
      url: "https://stream.example/live",
      onTitle: () => {},
      fetchImpl: station({
        headers: { "icy-metaint": "8", "icy-name": "Test FM", "icy-genre": "Talk" },
        chunks: [audio(8)],
      }),
    });
    expect(s.station).toMatchObject({ name: "Test FM", genre: "Talk" });
    await drain(s.audio);
  });

  // Plenty of stations announce nothing at all. That is a stream, not a failure.
  it("passes a stream with no metadata straight through", async () => {
    const onTitle = vi.fn();
    const s = await openStationStream({
      url: "https://stream.example/live",
      onTitle,
      fetchImpl: station({ chunks: [audio(64)] }),
    });
    expect(await drain(s.audio)).toHaveLength(64);
    expect(onTitle).not.toHaveBeenCalled();
  });

  it("refuses a metadata interval that is not one", async () => {
    const onTitle = vi.fn();
    const s = await openStationStream({
      url: "https://stream.example/live",
      onTitle,
      fetchImpl: station({ headers: { "icy-metaint": "99999999" }, chunks: [audio(64)] }),
    });
    expect(await drain(s.audio)).toHaveLength(64);
    expect(onTitle).not.toHaveBeenCalled();
  });

  it("throws when the station will not have us", async () => {
    await expect(openStationStream({
      url: "https://stream.example/live",
      onTitle: () => {},
      fetchImpl: station({ status: 404 }),
    })).rejects.toThrow(/HTTP 404/);
  });

  describe("a playlist standing in front of the stream", () => {
    /** Serves a playlist first, then the stream it names. */
    function twoStep(playlist: string, playlistType: string) {
      let call = 0;
      return (async (url: string) => {
        call += 1;
        if (call === 1) {
          return {
            ok: true, status: 200, body: new ReadableStream(),
            headers: { get: (n: string) => (n.toLowerCase() === "content-type" ? playlistType : null) },
            text: async () => playlist,
          } as unknown as Response;
        }
        const stream = new ReadableStream<Uint8Array>({
          start(c) { c.enqueue(new Uint8Array(audio(32))); c.close(); },
        });
        return {
          ok: true, status: 200, body: stream, seenUrl: url,
          headers: { get: (n: string) => (n.toLowerCase() === "content-type" ? "audio/mpeg" : null) },
          text: async () => "",
        } as unknown as Response;
      }) as unknown as typeof fetch;
    }

    // url_resolved usually spares us this, but when it is empty the raw url is routinely a
    // .pls -- and an <audio> element handed one plays nothing, silently.
    it("follows a PLS to the stream it names", async () => {
      const s = await openStationStream({
        url: "https://stream.example/listen.pls",
        onTitle: () => {},
        fetchImpl: twoStep("[playlist]\nFile1=http://real.example/live\n", "audio/x-scpls"),
      });
      expect(await drain(s.audio)).toHaveLength(32);
    });

    it("follows a plain M3U too", async () => {
      const s = await openStationStream({
        url: "https://stream.example/listen.m3u",
        onTitle: () => {},
        fetchImpl: twoStep("#EXTM3U\nhttp://real.example/live\n", "audio/x-mpegurl"),
      });
      expect(await drain(s.audio)).toHaveLength(32);
    });

    // The host named inside a stranger's file gets the same check as the one we were given.
    it("checks the host a playlist names before following it", async () => {
      await expect(openStationStream({
        url: "https://stream.example/listen.pls",
        onTitle: () => {},
        fetchImpl: twoStep("[playlist]\nFile1=http://192.168.1.1/x\n", "audio/x-scpls"),
        assertHost: async () => { throw new Error("blocked"); },
      })).rejects.toThrow(/blocked/);
    });

    it("refuses a playlist naming nothing playable", async () => {
      await expect(openStationStream({
        url: "https://stream.example/listen.pls",
        onTitle: () => {},
        fetchImpl: twoStep("[playlist]\nFile1=file:///etc/passwd\n", "audio/x-scpls"),
      })).rejects.toThrow(/names nothing playable/);
    });

    // A chain of playlists pointing at each other is an obvious way to waste this server.
    it("follows one playlist and no further", async () => {
      const always = (async () => ({
        ok: true, status: 200, body: new ReadableStream(),
        headers: { get: (n: string) => (n.toLowerCase() === "content-type" ? "audio/x-scpls" : null) },
        text: async () => "[playlist]\nFile1=http://next.example/again.pls\n",
      })) as unknown as typeof fetch;
      await expect(openStationStream({
        url: "https://stream.example/listen.pls", onTitle: () => {}, fetchImpl: always,
      })).rejects.toThrow(/another playlist/);
    });

    // A live stream must never be buffered looking for a playlist inside it.
    it("says so plainly when a station serves something that is not audio at all", async () => {
      await expect(openStationStream({
        url: "https://stream.example/live",
        onTitle: () => {},
        fetchImpl: station({
          headers: { "content-type": "text/html" },
          chunks: [Buffer.from("<html><body>Not found</body></html>")],
        }),
      })).rejects.toThrow(/not audio/);
    });
  });
});