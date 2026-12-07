import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * "Update now" from the wall (Settings -> Updates).
 *
 * The server runs unprivileged in a container and cannot pull its own image, so, like power-off,
 * it drops a request file the host is watching (scripts/shelf-update.path). The host runs
 * `shelf update-from-wall`, which writes its progress to update.status beside the request:
 * running, then current (nothing newer), updated, or failed. An update restarts this server, so
 * "updated" is read by the new one.
 */
export type UpdateState = "requested" | "running" | "current" | "updated" | "failed";
export interface UpdateStatus { state: UpdateState; at: string; detail: string }

const HOST_STATES: ReadonlySet<string> = new Set(["running", "current", "updated", "failed"]);

/**
 * A request the host has not picked up in this long means no watcher is listening -- the host half
 * was never installed (install.sh step 9). Said, rather than "Updating…" forever.
 */
export const NO_ANSWER_MS = 60_000;
/** A run that has said "running" this long has died part-way (a pull cannot take this long). */
export const STUCK_RUNNING_MS = 15 * 60_000;
/** How long a finished update's outcome stays in Settings. After that it is old news. */
export const RESULT_SHOWN_MS = 60 * 60_000;

/**
 * The overnight update's last word (Settings -> Updates -> "Update automatically"): the host's
 * `shelf autoupdate`, run by shelf-autoupdate.timer, writes autoupdate.status beside the request.
 * It installs only finished releases (vX.Y.Z), only at the chosen time and only when nothing is
 * playing. Unlike "Update now" its result stays until the next night: the morning is when someone
 * looks.
 */
export type AutoUpdateState = "current" | "updated" | "skipped" | "failed";
export interface AutoUpdateStatus { state: AutoUpdateState; at: string; detail: string }
const AUTO_STATES: ReadonlySet<string> = new Set(["current", "updated", "skipped", "failed"]);

export function createUpdates(opts: { requestPath: string; now?: () => Date }) {
  const now = opts.now ?? (() => new Date());
  const statusPath = join(dirname(opts.requestPath), "update.status");
  let requestedAt: string | null = null;

  const readHost = async (): Promise<UpdateStatus | null> => {
    try {
      const raw = JSON.parse(await readFile(statusPath, "utf8")) as Partial<UpdateStatus>;
      if (typeof raw.state !== "string" || !HOST_STATES.has(raw.state) || typeof raw.at !== "string") return null;
      return { state: raw.state as UpdateState, at: raw.at, detail: typeof raw.detail === "string" ? raw.detail.slice(0, 200) : "" };
    } catch {
      return null;
    }
  };

  const autoPath = join(dirname(opts.requestPath), "autoupdate.status");

  return {
    async auto(): Promise<AutoUpdateStatus | null> {
      try {
        const raw = JSON.parse(await readFile(autoPath, "utf8")) as Partial<AutoUpdateStatus>;
        if (typeof raw.state !== "string" || !AUTO_STATES.has(raw.state) || typeof raw.at !== "string") return null;
        return { state: raw.state as AutoUpdateState, at: raw.at, detail: typeof raw.detail === "string" ? raw.detail.slice(0, 200) : "" };
      } catch {
        return null;
      }
    },
    async request(): Promise<void> {
      requestedAt = now().toISOString();
      await writeFile(opts.requestPath, `${requestedAt}\n`);
    },
    /** The latest word on an update: the host's, unless a request is newer than anything it has said. */
    async status(): Promise<UpdateStatus | null> {
      const host = await readHost();
      const age = (at: string): number => now().getTime() - Date.parse(at);
      if (requestedAt !== null && (host === null || Date.parse(host.at) < Date.parse(requestedAt))) {
        if (age(requestedAt) <= NO_ANSWER_MS) return { state: "requested", at: requestedAt, detail: "" };
        return age(requestedAt) > NO_ANSWER_MS + RESULT_SHOWN_MS ? null
          : { state: "failed", at: requestedAt, detail: "the Pi's update service did not answer" };
      }
      if (host?.state === "running") {
        const stuckFor = age(host.at) - STUCK_RUNNING_MS;
        if (stuckFor <= 0) return host;
        return stuckFor > RESULT_SHOWN_MS ? null : { state: "failed", at: host.at, detail: "the update stopped part-way" };
      }
      return host !== null && age(host.at) > RESULT_SHOWN_MS ? null : host;
    },
  };
}
export type Updates = ReturnType<typeof createUpdates>;
