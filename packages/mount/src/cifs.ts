import { spawn } from "node:child_process";

export interface ShareSpec {
  host: string;
  share: string;
  /**
   * Empty for a guest share, which is the shape to prefer.
   *
   * A read-only guest share is the best arrangement available here: there is no password to
   * store, none to transmit, and none to leak. Credentials exist for shares that insist on
   * them, not as the normal case.
   */
  user: string;
  domain?: string | undefined;
  subpath?: string | undefined;
}

/** Whether this share is mounted as a guest, with no credentials at all. */
export const isGuest = (spec: ShareSpec): boolean => spec.user.trim() === "";

/**
 * A share name that cannot be talked into meaning something else.
 *
 * These strings are typed by a person and end up as arguments to a privileged mount. They are
 * never passed through a shell -- `spawn` is given an argv array, so there is no shell to
 * inject into -- but they can still be talked into meaning a different path, so a leading
 * dash, a comma, or a `..` is refused outright rather than escaped.
 */
const SAFE_NAME = /^[A-Za-z0-9._-]{1,255}$/;
const SAFE_PATH_SEGMENT = /^[A-Za-z0-9._ -]{1,255}$/;

export function validateShare(spec: ShareSpec): void {
  if (!SAFE_NAME.test(spec.host) || spec.host.startsWith("-")) {
    throw new Error("invalid host");
  }
  if (!SAFE_NAME.test(spec.share) || spec.share.startsWith("-")) {
    throw new Error("invalid share name");
  }
  if (spec.subpath !== undefined && spec.subpath !== "") {
    const segments = spec.subpath.split("/").filter((s) => s !== "");
    if (segments.length === 0 || segments.some((s) => s === ".." || !SAFE_PATH_SEGMENT.test(s))) {
      throw new Error("invalid subpath");
    }
  }
  // A comma ends an option in the -o list, so a username containing one could append options
  // of its own. The credentials file below avoids that, and this refuses it anyway. An empty
  // user is not invalid -- it means a guest mount, and there is no credentials file at all.
  if (spec.user.includes(",") || spec.user.includes("\n")) throw new Error("invalid user");
  if (spec.domain?.includes(",") || spec.domain?.includes("\n")) throw new Error("invalid domain");
}

export function uncPath(spec: ShareSpec): string {
  const sub = (spec.subpath ?? "").split("/").filter((s) => s !== "").join("/");
  return `//${spec.host}/${spec.share}${sub ? `/${sub}` : ""}`;
}

/**
 * The mount options.
 *
 * **The password is not here, and must never be.** Options end up in `/proc/mounts` and in
 * any process listing, so a password on the command line is a password readable by anything
 * on the box. It goes in a credentials file that exists for the length of the call.
 *
 * `ro` because Shelf never writes to anyone's music, and saying so at the mount is stronger
 * than remembering not to.
 */
export function mountOptions(spec: ShareSpec, credentialsFile: string | null): string {
  const options = [
    // A guest share has no credentials file, and saying `guest` is what tells cifs not to
    // prompt for a password it is never going to be given.
    credentialsFile === null ? "guest" : `credentials=${credentialsFile}`,
    "ro",
    "nosuid",
    "nodev",
    "noexec",
    "iocharset=utf8",
    // Survives a NAS that sleeps: the mount comes back rather than wedging every process
    // that touches it.
    "soft",
    "vers=3.0",
  ];
  if (spec.domain) options.push(`domain=${spec.domain}`);
  return options.join(",");
}

export function credentialsFileContents(spec: ShareSpec, password: string): string {
  return `username=${spec.user}\npassword=${password}\n${spec.domain ? `domain=${spec.domain}\n` : ""}`;
}

export interface RunResult { ok: boolean; error?: string }

/**
 * Runs a command with an argv array -- never a shell string. Output is captured so a failure
 * can be reported, but **stderr is the only thing quoted back**, and callers must not put a
 * password anywhere a command can echo it.
 */
export function run(
  command: string,
  args: readonly string[],
  spawnImpl: typeof spawn = spawn,
): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawnImpl(command, [...args]);
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    child.on("error", (e: Error) => resolve({ ok: false, error: e.message }));
    child.on("close", (code: number | null) => {
      resolve(code === 0 ? { ok: true } : { ok: false, error: stderr.trim() || `exit ${code}` });
    });
  });
}

export function mountArgs(spec: ShareSpec, target: string, credentialsFile: string | null): string[] {
  return ["-t", "cifs", uncPath(spec), target, "-o", mountOptions(spec, credentialsFile)];
}
