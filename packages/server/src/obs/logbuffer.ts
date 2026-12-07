/**
 * A small in-memory ring of the most recent warnings and errors, so the wall can show what has
 * been going wrong without anyone opening a terminal to read `docker logs`.
 *
 * It works by teeing `console.warn` and `console.error`: every existing call across the server
 * still prints exactly as before, and a copy is kept here. That is deliberate -- it captures the
 * warnings already written (station health, bearer repair, art failures, and the rest) with no
 * new logging calls to add or maintain. Only warnings and errors: info-level `console.log` is
 * chatter, and a maintenance view is for the things that need attention.
 *
 * Bounded and process-local: it holds the last `max` entries and dies with the process. That is
 * enough for "what just happened"; the full history is still in the container logs.
 */
export interface LogEntry {
  /** ISO instant the line was logged. */
  at: string;
  level: "warn" | "error";
  message: string;
}

const DEFAULT_MAX = 200;
/** A single message cannot be allowed to blow the buffer -- a stack trace is plenty at 4k. */
const MAX_MESSAGE = 4000;

function formatArg(a: unknown): string {
  if (a instanceof Error) return a.stack ?? `${a.name}: ${a.message}`;
  if (typeof a === "string") return a;
  try {
    return JSON.stringify(a);
  } catch {
    return String(a);
  }
}

const formatArgs = (args: unknown[]): string =>
  args.map(formatArg).join(" ").slice(0, MAX_MESSAGE);

export function createLogBuffer(max = DEFAULT_MAX) {
  const entries: LogEntry[] = [];

  const push = (level: LogEntry["level"], args: unknown[]): void => {
    entries.push({ at: new Date().toISOString(), level, message: formatArgs(args) });
    if (entries.length > max) entries.shift();
  };

  return {
    /** The kept warnings and errors, newest first. */
    recent(): LogEntry[] {
      return [...entries].reverse();
    },

    /** For tests and any direct producer that is not going through console. */
    add(level: LogEntry["level"], message: string): void {
      push(level, [message]);
    },

    /**
     * Start teeing `console.warn`/`console.error` into the buffer, keeping the original output.
     * Returns a function that restores the originals (used by tests). Call once, early.
     */
    capture(): () => void {
      const origWarn = console.warn.bind(console);
      const origError = console.error.bind(console);
      console.warn = (...a: unknown[]): void => { push("warn", a); origWarn(...a); };
      console.error = (...a: unknown[]): void => { push("error", a); origError(...a); };
      return () => { console.warn = origWarn; console.error = origError; };
    },
  };
}
