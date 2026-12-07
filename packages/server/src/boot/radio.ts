import type { Database } from "better-sqlite3";
import { checkStations, createBearerProbe, healStation } from "../radio/healthcheck.js";
import { createStationHistory } from "../radio/history.js";
import { createNowPlayingArt } from "../radio/nowPlayingArt.js";
import { seedDefaultStations } from "../radio/seed.js";
import { createStations } from "../radio/stations.js";
import { createBbcRms } from "../radioprovider/bbcrms.js";
import { createRadioBrowserProvider } from "../radioprovider/radiobrowser.js";

/**
 * The radio's pieces: kept stations and their history, the directory they came from, the BBC's
 * now-playing source and the per-track art it fetches. Seeds an empty shelf and starts the boot
 * health sweep as it goes. Moved out of main.ts unchanged (code-health 2b).
 */
export function buildRadio(deps: { db: Database; contact: string }) {
  const stations = createStations(deps.db);
  const stationHistory = createStationHistory(deps.db);

  // A brand-new, empty shelf gets the BBC national stations so the first boot is not silent. Only
  // seeds when the shelf is empty, so it never fights a curated or pruned list. See radio/seed.ts.
  const seeded = seedDefaultStations(stations);
  if (seeded > 0) console.log(`[shelf] seeded ${seeded} default stations onto an empty shelf`);

  // Radio Browser asks for a contactable agent string, the same courtesy MusicBrainz requires,
  // so it reuses the same address. Nothing here is fetched faster than once a second.
  const stationProvider = createRadioBrowserProvider({ contact: deps.contact });
  const providers = { [stationProvider.name]: stationProvider };

  // Stream URLs rot -- a directory re-points a station, a host starts answering with a redirect --
  // and a redirected HLS manifest fails silently (its segments 404 at the new host). So on boot,
  // probe every kept station and re-resolve the broken ones from their directory, the same repair
  // a listener would do by hand. Fire-and-forget: a slow directory or dead stream must never hold
  // up the wall, and every repair is deduped/rate-limited by the provider it goes back to.
  void checkStations({ stations, providers, probe: createBearerProbe() })
    .then(({ checked, repaired, failed }) => {
      if (repaired > 0 || failed > 0) {
        console.log(`[shelf] station health: ${checked} checked, ${repaired} repaired, ${failed} still broken`);
      }
    }).catch((e) => console.warn("[shelf] station health check failed:", e));

  // BBC (and other manifest) stations carry no ICY, so their now-playing is fetched from the BBC
  // RMS public metadata API on a timer while such a station plays.
  const rms = createBbcRms({ contact: deps.contact });
  // Per-track artwork the poll fetches and proxies, so the wall shows a BBC image without ever
  // fetching one itself. In-memory only -- it changes every song and dies with the process.
  const nowPlayingArt = createNowPlayingArt();

  return {
    stations, stationHistory, stationProvider, rms, nowPlayingArt,
    // When the wall reports it could not play a station, re-resolve that one station's bearer on
    // demand -- the same repair the boot sweep does, but triggered by the failure rather than a
    // timer. No-op for a station whose URL still answers (a transient blip).
    healStation: (id: number) => healStation({ stations, providers, probe: createBearerProbe(), id }),
  };
}
