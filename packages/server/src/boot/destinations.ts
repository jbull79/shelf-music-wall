import type { Database } from "better-sqlite3";
import type { Config } from "../config.js";
import { createLiveMediaBase, liveAddress } from "../net/mediaBase.js";
import type { BluetoothClient } from "../bluetooth/client.js";
import { createCodecs } from "../bluetooth/codecs.js";
import { createConnectSpeaker } from "./connectSpeaker.js";
import { createDestinations, type LocalTarget } from "../player/destinations.js";
import type { createMediaSessions } from "../player/mediaSessions.js";
import { createDestinationRouter, type DestinationRouter } from "../player/routing.js";
import type { createPlayerService } from "../player/service.js";
import type { Sink } from "../sinks/types.js";
import { discoverSonos } from "../sinks/sonos/discover.js";
import { createLocalSink } from "../sinks/local/index.js";
import { createSonosSink, sonosTransport } from "../sinks/sonos/index.js";
import { createPactlDevices, createPactlStreamState, createPactlVolumeMode, createStubDevices } from "../system/audioDevices.js";

/**
 * Where the music can come out, and the machinery to move it there.
 *
 * The address matters more than anything else here: a Sonos fetches our stream itself, from
 * its own place on the network, so the base URL must be one *the speaker* can reach. Null when
 * this machine has no LAN address at all, in which case Sonos destinations are not offered
 * rather than being offered and silently failing. Moved out of main.ts unchanged (code-health 2b).
 */
/**
 * The address speakers fetch from moved (the cable pulled or put back, spec goal 5). A Sonos in
 * use was handed URLs at the old address, so it is chosen again: the router's swap builds a fresh
 * sink, at the new address, and loads the track at the player's position -- the music carries on.
 * Every other output plays from this machine, and is left alone.
 */
export function followAddress(
  router: Pick<DestinationRouter, "current" | "select">,
  log: (line: string) => void = console.log,
  /** Search for speakers again first: the one that ran while the link changed may have found none. */
  rediscover: () => Promise<void> = async () => {},
) {
  // Each change gets a number; a newer one takes over and the older's retries stop.
  let change = 0;
  return (url: string | null): void => {
    const mine = ++change;
    if (url === null) {
      log("network: no LAN address — speakers cannot fetch from Shelf until one returns");
      return;
    }
    log(`network: speakers now fetch from ${url}`);
    const id = router.current();
    if (!id.startsWith("sonos:")) return;
    // The speaker may be briefly unknown -- discovery can come back empty while the link changes
    // -- so a refusal is said and tried again, for a minute and a half, rather than left with the
    // speaker holding a dead URL and the music stopped (review 2).
    const attempt = (tries: number): void => {
      if (mine !== change || router.current() !== id) return;
      void router.select(id).catch((e: unknown) => ({ ok: false, reason: String(e) })).then((r) => {
        if (r.ok || mine !== change) return;
        if (tries >= RETRIES) {
          log("network: gave up handing the speaker the new address — choose it again on the wall");
          return;
        }
        log(`network: could not hand the speaker the new address (${r.reason ?? "no reason"}) — trying again`);
        setTimeout(() => attempt(tries + 1), RETRY_MS).unref?.();
      });
    };
    void rediscover().catch(() => {}).then(() => attempt(0));
  };
}
/** How often, and how many more times, a refused hand-over is tried: 90 s, past a discovery cycle. */
export const RETRY_MS = 10_000;
export const RETRIES = 9;

export function buildDestinations(deps: {
  config: Pick<Config, "mediaBaseUrl" | "companionPort" | "port" | "audioDevices" | "hostNetwork">;
  db: Database;
  /** "This screen" with no output behind it (sinks/none.ts). */
  sink: Sink;
  player: ReturnType<typeof createPlayerService>;
  mediaSessions: ReturnType<typeof createMediaSessions>;
  /** The Bluetooth helper client, when this machine has one. */
  bluetooth?: BluetoothClient;
  /** A local sink's output came up or went away (the meters follow it). */
  onLocalOutputChanged?: () => void;
  /** The Pi's screen output appeared or changed: "This screen" is applied again. */
  onScreenChanged?: () => void;
}) {
  const { config, player } = deps;
  // Sonos fetches the media route, which lives on the companion (LAN) surface now that the kiosk is
  // loopback-only. So the address handed to a speaker is the companion port, not the kiosk port.
  // It follows the live link: see followAddress, wired to the router below.
  const mediaBase = createLiveMediaBase({
    explicit: config.mediaBaseUrl, port: config.companionPort,
    read: liveAddress({ hostNetwork: config.hostNetwork }),
    onChange: (url) => onMoved(url),
  });
  if (URL.parse(config.mediaBaseUrl)?.port === String(config.port)) {
    // A pre-Phase-2 .env: this names the kiosk, which is loopback-only on the Pi, so a speaker
    // (and a phone scanning the pairing QR) would be pointed at a port the LAN cannot reach.
    console.warn(`destinations: SHELF_MEDIA_BASE_URL names the kiosk port ${config.port}; `
      + `the media route is on the companion port ${config.companionPort} -- update docker/.env`);
  }
  if (mediaBase.current() === null) {
    console.log("destinations: no LAN address — Sonos speakers cannot be offered");
  } else {
    console.log(`destinations: speakers will fetch from ${mediaBase.current()}`);
  }

  // A sound card and a paired Bluetooth speaker are the same thing to the registry: a named
  // output. None are offered by default -- see config.audioDevices.
  const audioDevices = config.audioDevices === "pactl" ? createPactlDevices()
    : config.audioDevices === "stub" ? createStubDevices() : undefined;
  // Only real PipeWire has streams to check; the stub's outputs never change.
  const streamState = config.audioDevices === "pactl" ? createPactlStreamState() : undefined;
  const outputVolumeMode = config.audioDevices === "pactl" ? createPactlVolumeMode() : undefined;
  const destinations = createDestinations({
    db: deps.db,
    ...(deps.bluetooth ? { bluetooth: deps.bluetooth } : {}),
    discover: async () => (mediaBase.current() === null ? [] : discoverSonos()),
    ...(audioDevices ? { audioDevices } : {}),
    ...(deps.onScreenChanged ? { onScreenChanged: deps.onScreenChanged } : {}),
  });

  // The local sink playing now, if any: a codec switch tells it its output is about to change.
  let liveLocal: ReturnType<typeof createLocalSink> | null = null;
  // A speaker's codec (LDAC/aptX), chosen in Settings or by default; needs PipeWire to ask.
  const codecs = deps.bluetooth && config.audioDevices === "pactl"
    ? createCodecs({
      db: deps.db,
      bus: async () => (await deps.bluetooth!.status()).adapter.bus ?? null,
      onSwitch: () => { liveLocal?.expectOutputChange(); },
    })
    : undefined;
  const connectSpeaker = createConnectSpeaker({
    bluetoothOutput: (address) => destinations.bluetoothOutput(address),
    connect: async (address) => (deps.bluetooth ? deps.bluetooth.connect(address) : null),
    codecs,
  });

  const makeLocal = (target: LocalTarget, softVolume: boolean) => (liveLocal = createLocalSink({
      name: target.name,
      localBaseUrl: `http://127.0.0.1:${config.port}`,
      ensureOutput: async (signal) =>
        target.kind === "output" ? target.output : connectSpeaker(target.address, signal),
      onPosition: (p) => player.reportPosition(p),
      onEnded: () => player.trackEnded(),
      onLost: (reason) => player.reportOutputLost(reason),
      onTrackFailed: () => { void player.reportStreamError(); },
      ...(deps.onLocalOutputChanged ? { onOutputChanged: deps.onLocalOutputChanged } : {}),
      // The output vanishing (a speaker dropped) or being recreated under it (a codec switch) is
      // noticed here, not by mpv: see the sink.
      ...(streamState ? { streamState } : {}),
      // An output with no hardware volume is fed full level and turned down in mpv (the owner, 2026-10-20).
      ...(outputVolumeMode ? { outputVolumeMode } : {}),
      softVolume,
    }));

  const router = createDestinationRouter({
    destinations,
    noOutputSink: deps.sink,
    makeSonosSink: (device) => createSonosSink({
      host: device.host,
      mediaBaseUrl: mediaBase.current() ?? "",
      sessions: deps.mediaSessions,
      localBaseUrl: `http://127.0.0.1:${config.port}`,
      name: device.room,
      onLoadFailed: () => { void player.reportStreamError(); },
    }),
    makeLocalSink: (target) => makeLocal(target, false),
    // the native wall's "This screen": the Pi's own output, Shelf's level as mpv's (ruling 5)
    makeScreenSink: (target) => makeLocal(target, true),
    ...(deps.bluetooth ? {
      connectBluetooth: async (address: string) => {
        const ok = (await connectSpeaker(address)) !== null;
        if (ok) await destinations.refreshBluetooth(); // the picker shows it connected now
        return ok;
      },
    } : {}),
    setSink: (next) => player.setSink(next),
    reportPosition: (p) => player.reportPosition(p),
    transport: (host) => sonosTransport(host),
    // A Sonos has no 'ended' event; the transport poll notices a finished track and advances,
    // gated on the player still meaning to play so a user stop/pause is not read as an ending.
    onEnded: () => player.trackEnded(),
    isPlaying: () => player.getState().status === "playing",
    // A speaker that never starts is a failed play, reported the way the wall's own audio is.
    onStuck: () => { void player.reportStreamError(); },
    currentId: () => player.getState().current?.workId ?? null,
  });

  const onMoved = followAddress(router, console.log, () => destinations.refresh());
  mediaBase.start();

  return { mediaBase, destinations, router, codecs };
}
