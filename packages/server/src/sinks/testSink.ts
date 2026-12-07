import type { Sink, SinkCommand } from "./types.js";

/** Tests only: a local-kind sink that hands every command to `record`. */
export function recordingSink(record: (cmd: SinkCommand) => void, name = "test", opts: { gapless?: boolean } = {}): Sink {
  return { name, kind: "local", send: record, ...(opts.gapless ? { gapless: true } : {}) };
}
