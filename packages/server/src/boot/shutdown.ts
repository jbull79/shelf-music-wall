/**
 * Take the music with us.
 *
 * Node's default action for SIGTERM is to end the process on the spot, which is exactly wrong
 * here: nothing in this process decodes audio. The sound is in its own mpv or inside a Sonos,
 * and neither of them finds out that the server has gone -- least of all a manifest station,
 * which the player fetches straight from the broadcaster with this server nowhere in the path. `shelf down` would return, the Pi would power off, and the radio would
 * still be playing.
 *
 * `docker compose down` sends SIGTERM and waits ten seconds before it kills, so there is time
 * to say stop properly. Order matters: the player is stopped while the sockets are still open,
 * so the wall hears that it stopped, and only then is the server closed.
 * Moved out of main.ts unchanged (code-health 2b).
 */
const STOP_FLUSH_MS = 250;

export function installShutdown(deps: {
  /** Timers to stop first: the transport poller and the speaker search both hold them. */
  stopTimers: () => void;
  stopPlayer: () => Promise<void>;
  closeServer: () => Promise<void>;
}): void {
  let stopping = false;

  async function shutdown(signal: string): Promise<void> {
    // A second Ctrl-C, or a SIGTERM chasing a SIGINT, must not restart this half-way through.
    if (stopping) return;
    stopping = true;
    console.log(`shelf-server: ${signal} — stopping playback`);

    deps.stopTimers();

    try {
      await deps.stopPlayer();
    } catch (e) {
      console.error(`shutdown: playback did not stop cleanly: ${e}`);
    }

    // The stopped state for the wall is a frame that has been queued, not yet flushed; closing
    // the server underneath it would drop it. It costs a quarter-second to try.
    await new Promise((r) => setTimeout(r, STOP_FLUSH_MS));

    try {
      await deps.closeServer();
    } catch (e) {
      console.error(`shutdown: server did not close cleanly: ${e}`);
    }

    console.log("shelf-server: stopped");
    process.exit(0);
  }

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => { void shutdown(signal); });
  }
}
