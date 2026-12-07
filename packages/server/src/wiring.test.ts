import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Every field on `ServerDeps` is optional, because tests build partial servers — a health-only
 * server, an art-only server. That is deliberate and worth keeping. Its cost is that the real
 * entrypoint can silently omit one: `buildServer` gates each group of routes on its
 * dependencies being present, so a missing field does not fail to compile and does not fail a
 * unit test. It fails as a 404 on a route nobody's test exercises.
 *
 * That is exactly what happened to the playlist routes. They shipped, every test passed, and
 * `/api/playlists` returned 404 on the running server until it was noticed by hand two tasks
 * later. This test is the guard: production must wire everything the server knows how to serve.
 *
 * If you are here because this failed: either pass the missing dependency in `main.ts`, or, if
 * the field genuinely should not be wired in production, add it to `NOT_WIRED_IN_PRODUCTION`
 * below with a comment saying why.
 */

const NOT_WIRED_IN_PRODUCTION = new Set<string>([
  // A seam for the stream-proxy tests, which need to answer an upstream fetch without a live
  // Navidrome. Production leaves it unset on purpose and gets the global fetch; passing one
  // here would mean the running server used a stub.
  "fetchImpl",
  // A seam for the podcast-feed tests, which need to answer a feed fetch without a live
  // network. Production leaves it unset and gets the real fetchFeed inside podcasts/subscribe.ts.
  "podcastFetchFeed",
  // A test hook so a unit test can observe an unsubscribe without a player. Production's
  // equivalent -- player.stopIfShow(id) -- is already called inside buildServer itself.
  "onPodcastUnsubscribed",
  // Timing seams for the rescan tests, so they need not wait a real second between looks for
  // the index's scan to start. Production leaves them unset and gets 1 s x 15 in api/routes.ts.
  "scanStartPollMs",
  "scanStartPolls",
]);

function read(relative: string): string {
  return readFileSync(new URL(relative, import.meta.url), "utf8");
}

function serverDepsFields(source: string): string[] {
  const block = /export interface ServerDeps \{([\s\S]*?)\n\}/.exec(source);
  if (!block) throw new Error("could not find the ServerDeps interface in index.ts");
  return [...block[1]!.matchAll(/^\s{2}(\w+)\??:/gm)].map((m) => m[1]!);
}

function buildServerCall(source: string): string {
  // Anchored on a `});` at the start of a line, not the first `})` found: a conditional
  // spread inside the call -- `...(mount ? { mount } : {})` -- closes a brace and a paren
  // together, which truncated a non-greedy match and reported every dependency after it as
  // missing. The error then pointed at eight innocent fields.
  // The deps are one object, `serverDeps`, since the phone's control routes share them.
  const call = /const serverDeps: ServerDeps = \{([\s\S]*?)\n\};/.exec(source);
  if (!call) throw new Error("could not find the buildServer call in main.ts");
  return call[1]!;
}

describe("production wiring", () => {
  it("passes every dependency the server knows how to use", () => {
    const fields = serverDepsFields(read("./index.ts"));
    const call = buildServerCall(read("./main.ts"));

    // Sanity: if the parsing above silently matched nothing, the assertion below would
    // pass vacuously and this guard would be worthless.
    expect(fields.length).toBeGreaterThan(3);

    const missing = fields.filter(
      (f) => !NOT_WIRED_IN_PRODUCTION.has(f) && !new RegExp(`\\b${f}\\b`).test(call),
    );

    expect(
      missing,
      `main.ts does not pass ${missing.join(", ")} to buildServer, so the routes gated on `
        + "those will 404 on the running server while every test still passes.",
    ).toEqual([]);
  });
});

/**
 * The entrypoint is a composition root, not a unit: there is nothing to construct and assert
 * on, so what it wires can only be checked by reading it. That is the same bargain the test
 * above makes, for the same reason.
 *
 * This one guards the shutdown path. Node's default action for SIGTERM ends the process
 * immediately, and nothing here decodes audio -- the sound is in a browser or in a speaker,
 * and a manifest station is fetched from the broadcaster with this server nowhere in the path.
 * Without a handler, `shelf down` returns and the radio keeps playing to an empty house.
 */
describe("shutting the server down", () => {
  // The signal handling lives in boot/shutdown.ts; main.ts says what "stop" and "close" mean.
  const main = (): string => read("./main.ts");
  const shutdown = (): string => read("./boot/shutdown.ts");

  it("handles the signals a container and a terminal actually send", () => {
    const source = shutdown();
    expect(source).toMatch(/process\.on\(/);
    expect(source).toContain("SIGTERM");
    expect(source).toContain("SIGINT");
    expect(main()).toMatch(/installShutdown\(/);
  });

  it("stops playback rather than only closing the server", () => {
    // `app.close()` alone drops the sockets without ever saying stop, which is the bug: the
    // page keeps its source and keeps decoding.
    expect(main()).toMatch(/stopPlayer: \(\) => player\.shutdown\(\)/);
    expect(main()).toMatch(/closeServer: \(\) => app\.close\(\)/);
  });

  it("stops playback before closing the server, because the stop travels over a socket", () => {
    const source = shutdown();
    const stop = source.indexOf("await deps.stopPlayer()");
    const close = source.indexOf("await deps.closeServer()");
    expect(stop).toBeGreaterThan(-1);
    expect(close).toBeGreaterThan(-1);
    expect(stop).toBeLessThan(close);
  });
});

/**
 * Scanning is Shelf-owned now (boot/catalogCycle.ts maybeScan, gated on every source being connected).
 * Navidrome must not scan on its own, or it can fire against an empty mount and flag the whole
 * library missing -- the restart bug of 2026-09-09. This guards the compose settings so that
 * cannot creep back.
 */
describe("Navidrome does not own scanning", () => {
  const pi = (): string => read("../../../docker/compose.pi.yml");

  it("has scan-on-startup off", () => {
    expect(pi()).toMatch(/ND_SCANNER_SCANONSTARTUP:\s*"false"/);
  });

  it("has no auto schedule", () => {
    // "0" (off), never "@every ...".
    expect(pi()).toMatch(/ND_SCANSCHEDULE:\s*"0"/);
    expect(pi()).not.toMatch(/ND_SCANSCHEDULE:\s*"@every/);
  });

  it("never hard-purges missing files", () => {
    expect(pi()).not.toMatch(/ND_SCANNER_PURGEMISSING:\s*always/);
  });
});

/**
 * A CIFS connection lives in the network namespace of the process that mounted it. On a Docker
 * bridge that is the mount sidecar's own, which Docker tears down at shutdown before the share is
 * unmounted -- so every power-off waited out systemd's 90 s unmount timeout (shelf, 2026-10-28).
 * On the host's network the connection outlives the container.
 */
describe("the mount sidecar's shares outlive the container", () => {
  const pi = (): string => read("../../../docker/compose.pi.yml");

  it("runs on the host's network", () => {
    const block = /\n {2}shelf-mount:\n([\s\S]*?)\n {2}[a-z][\w-]*:\n/.exec(pi())?.[1] ?? "";
    expect(block).toMatch(/\n\s+network_mode: host\n/);
  });
});
