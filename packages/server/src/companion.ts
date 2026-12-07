import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { makeDeviceGuard } from "./auth/guard.js";
import { registerPairingClaimRoute } from "./api/pairing.js";
import { registerCompanionRoutes, type CompanionReadDeps } from "./api/companionRoutes.js";
import { registerMediaRoute, registerPlayerRoutes, registerDestinationRoutes, type MediaDeps } from "./api/player.js";
import { registerCoverArtRoute, type CoverSource } from "./api/art.js";
import { registerNowPlayingArtRoute, type RadioDeps } from "./api/radio.js";
import type { DeviceStore } from "./auth/deviceStore.js";
import type { PairingStore } from "./auth/pairingStore.js";
import type { createPlayerService } from "./player/service.js";
import type { WsHubHandle } from "./api/ws.js";
import type { DestinationRouter } from "./player/routing.js";
import { registerNetworkRoutes } from "./api/network.js";
import type { NetworkClient } from "./network/client.js";

export interface CompanionDeps {
  devices: DeviceStore;
  pairing: PairingStore;
  read: CompanionReadDeps;
  /** When provided, the remote control can drive playback. */
  player?: ReturnType<typeof createPlayerService>;
  /** When provided, serves the session-scoped /media route a Sonos fetches (unguarded). */
  media?: MediaDeps;
  now?: () => number;
  /** The phone remote's build (packages/remote/dist), so a phone can load / and /pair. */
  remoteRoot?: string;
  /** Cover art for the phone. Unguarded: an <img> cannot send a Bearer header. */
  artCache?: CoverSource;
  /** Proxied BBC now-playing art, same reason. */
  nowPlayingArt?: RadioDeps["nowPlayingArt"];
  /** Output switching from the phone. */
  destinations?: DestinationRouter;
  /** Settings -> Network from the phone (spec: the wall and the phone). Absent: "not available". */
  network?: NetworkClient;
  /** The shared hub; the companion attaches as a controller surface. */
  ws?: WsHubHandle;
  /**
   * Full control (the owner 2026-11-02): the wall's own routes for stars, its settings, playlists,
   * stations, podcasts and Bluetooth (index.ts registerControlRoutes), inside the device guard.
   * When given, it serves the playlist, station and podcast reads too, so they are not doubled.
   */
  control?: (app: FastifyInstance) => void;
}

/**
 * The LAN-facing companion surface: a paired remote control, not an admin panel.
 *
 * The claim route is registered at the root, UNGUARDED, because a pairing device has no token
 * yet. Everything else lives inside an encapsulated plugin carrying the device guard, so the
 * `onRequest` hook applies to the reduced route set and nothing leaks past it. The kiosk's admin
 * routes are simply never registered here -- that omission is the security boundary.
 */
/** What a phone changes that the wall shows: only these send the walls "changed" (review M6). */
const SHOWN_ON_THE_WALL = ["/api/stars", "/api/settings/", "/api/playlists", "/api/radio/stations", "/api/podcasts/shows", "/api/podcasts/settings"];

export function buildCompanion(deps: CompanionDeps): FastifyInstance {
  const app = Fastify({ logger: false });

  // Unguarded: the pairing exchange itself.
  registerPairingClaimRoute(app, { devices: deps.devices, pairing: deps.pairing, ...(deps.now ? { now: deps.now } : {}) });

  // Unguarded: the Sonos media route. A speaker presents no device token; the playback-session
  // token in the URL is the whole authorisation. It lives here because the kiosk is loopback-only
  // on the Pi (P8 Phase 2), and this is the surface a speaker on the LAN can reach.
  if (deps.media) registerMediaRoute(app, deps.media);

  // Unguarded: images. An <img> cannot present a token, and covers and station logos are
  // neither private nor writable. Same handlers as the kiosk, so the same allow-list of sizes.
  if (deps.artCache) registerCoverArtRoute(app, deps.artCache);
  if (deps.nowPlayingArt) registerNowPlayingArtRoute(app, deps.nowPlayingArt);

  // The phone's live state. Outside the guard because a browser cannot put a header on a
  // WebSocket: the hub authenticates the first message instead and closes 4401 on failure.
  if (deps.ws) {
    const ws = deps.ws; const now = deps.now ?? Date.now;
    void app.register(async (scoped) => {
      await ws.attach(scoped, {
        role: "controller",
        verify: (token) => {
          const device = deps.devices.verify(token);
          if (!device) return false;
          deps.devices.touch(device.id, now());
          return true;
        },
      });
    });
  }

  // Guarded: the remote-control API.
  void app.register(async (scoped) => {
    scoped.addHook("onRequest", makeDeviceGuard(deps.devices, deps.now ?? Date.now));
    if (deps.control) {
      // A change made here: the walls fetch their shelves and settings again. The player's own
      // changes already reach them as state.
      const ws = deps.ws;
      if (ws) {
        scoped.addHook("onResponse", async (req, reply) => {
          if (req.method !== "GET" && reply.statusCode < 400 && SHOWN_ON_THE_WALL.some((p) => req.url.startsWith(p))) ws.broadcastChanged();
        });
      }
      const { playlists: _p, stations: _s, podcasts: _c, ...rest } = deps.read;
      registerCompanionRoutes(scoped, rest);
      deps.control(scoped);
    } else {
      registerCompanionRoutes(scoped, deps.read);
    }
    if (deps.player) registerPlayerRoutes(scoped, { player: deps.player, store: deps.read.store });
    if (deps.destinations) registerDestinationRoutes(scoped, { destinations: deps.destinations });
    // Inside the guard: only a paired phone may change the network. A Wi-Fi password crosses the LAN
    // here in plain HTTP with the pairing token -- acceptable on the home LAN, a known limit (spec).
    registerNetworkRoutes(scoped, { network: deps.network });
  });

  // Static bundle last: the phone remote (packages/remote), which is all this root holds. Any
  // path that is not a file or an API route is the remote -- /pair#<nonce> from the pairing QR, and
  // /remote.html, where home-screen icons saved before the remote had its own package still point.
  if (deps.remoteRoot) {
    void app.register(fastifyStatic, { root: deps.remoteRoot, prefix: "/" });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/")) return reply.code(404).send({ error: "not found" });
      return reply.sendFile("index.html");
    });
  }

  return app;
}
