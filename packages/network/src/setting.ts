import { readFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";

/**
 * "Turn Wi-Fi off while the cable is connected", kept in a file rather than Shelf's database: the
 * host's NetworkManager dispatcher (scripts/shelf-wifi-follow-cable) reads it, and must work with
 * every container down. One word, `on` or `off`; absent or unreadable is on, the spec's default.
 */
export function createOffWhenCabled(path: string): { get(): boolean; set(on: boolean): Promise<void> } {
  return {
    get() {
      try { return readFileSync(path, "utf8").trim() !== "off"; } catch { return true; }
    },
    async set(on) {
      // written beside and renamed over, so the dispatcher never reads half a word
      await writeFile(`${path}.new`, on ? "on\n" : "off\n");
      await rename(`${path}.new`, path);
    },
  };
}
