import { describe, expect, it, vi } from "vitest";
import {
  credentialsFileContents, isGuest, mountArgs, mountOptions, uncPath, validateShare, run,
  type ShareSpec,
} from "./cifs.js";

const share = (over: Partial<ShareSpec> = {}): ShareSpec =>
  ({ host: "nas.local", share: "music", user: "pi", ...over });

describe("validating what a person typed", () => {
  it("accepts an ordinary share", () => {
    expect(() => validateShare(share())).not.toThrow();
    expect(() => validateShare(share({ subpath: "Albums/FLAC" }))).not.toThrow();
  });

  // These strings become arguments to a privileged mount. There is no shell to inject into --
  // spawn takes an argv array -- but they can still be talked into meaning a different path.
  it("refuses a name that could be read as an option", () => {
    expect(() => validateShare(share({ host: "-o" }))).toThrow(/host/);
    expect(() => validateShare(share({ share: "-x" }))).toThrow(/share/);
  });

  it("refuses a subpath that climbs out", () => {
    expect(() => validateShare(share({ subpath: "../../etc" }))).toThrow(/subpath/);
    expect(() => validateShare(share({ subpath: "Albums/../../.." }))).toThrow(/subpath/);
  });

  // A comma ends an option in the -o list, so a username containing one could append options.
  it("refuses a user or domain that could append options", () => {
    expect(() => validateShare(share({ user: "pi,ro" }))).toThrow(/user/);
    expect(() => validateShare(share({ domain: "d,uid=0" }))).toThrow(/domain/);
    expect(() => validateShare(share({ user: "pi\nsomething" }))).toThrow(/user/);
  });

  it("refuses a host with a slash or a space", () => {
    expect(() => validateShare(share({ host: "nas/../evil" }))).toThrow(/host/);
    expect(() => validateShare(share({ host: "nas local" }))).toThrow(/host/);
  });
});

describe("the mount itself", () => {
  it("builds the UNC path, with a subpath when there is one", () => {
    expect(uncPath(share())).toBe("//nas.local/music");
    expect(uncPath(share({ subpath: "Albums/FLAC" }))).toBe("//nas.local/music/Albums/FLAC");
    expect(uncPath(share({ subpath: "/Albums/" }))).toBe("//nas.local/music/Albums");
  });

  // Options land in /proc/mounts and in any process listing. A password on the command line
  // is a password readable by anything on the box.
  it("keeps the password out of the options entirely", () => {
    const options = mountOptions(share(), "/tmp/creds");
    expect(options).toContain("credentials=/tmp/creds");
    expect(options).not.toMatch(/pass/i);
    expect(mountArgs(share(), "/mnt/shelf/2", "/tmp/creds").join(" ")).not.toMatch(/pass/i);
  });

  // Shelf never writes to anyone's music, and saying so at the mount is stronger than
  // remembering not to.
  it("mounts read-only, and without the ways a mount can be dangerous", () => {
    const options = mountOptions(share(), "/tmp/creds");
    for (const flag of ["ro", "nosuid", "nodev", "noexec"]) {
      expect(options.split(",")).toContain(flag);
    }
  });

  it("survives a NAS that sleeps rather than wedging everything that touches it", () => {
    expect(mountOptions(share(), "/tmp/creds").split(",")).toContain("soft");
  });

  it("passes the domain when there is one, and omits it when there is not", () => {
    expect(mountOptions(share({ domain: "WORKGROUP" }), "/c")).toContain("domain=WORKGROUP");
    expect(mountOptions(share(), "/c")).not.toContain("domain=");
  });

  it("writes credentials in the format mount.cifs expects", () => {
    const contents = credentialsFileContents(share({ domain: "WG" }), "hunter2");
    expect(contents).toBe("username=pi\npassword=hunter2\ndomain=WG\n");
  });

  it("builds an argv array, so there is no shell to inject into", () => {
    const args = mountArgs(share(), "/mnt/shelf/2", "/tmp/creds");
    expect(args[0]).toBe("-t");
    expect(args[1]).toBe("cifs");
    expect(args[2]).toBe("//nas.local/music");
    expect(args[3]).toBe("/mnt/shelf/2");
  });
});

describe("running a command", () => {
  const fakeSpawn = (code: number | null, stderr = "", error?: Error) =>
    vi.fn(() => {
      const handlers: Record<string, ((arg: unknown) => void)[]> = {};
      const child = {
        stderr: { on: (_e: string, fn: (c: Buffer) => void) => { if (stderr) fn(Buffer.from(stderr)); } },
        on: (event: string, fn: (arg: unknown) => void) => {
          (handlers[event] ??= []).push(fn);
          queueMicrotask(() => {
            if (error && event === "error") fn(error);
            if (!error && event === "close") fn(code);
          });
        },
      };
      return child as unknown as ReturnType<typeof import("node:child_process").spawn>;
    });

  it("reports success on exit zero", async () => {
    expect(await run("mount", ["-t"], fakeSpawn(0) as never)).toEqual({ ok: true });
  });

  it("quotes stderr back on failure, which is where the reason lives", async () => {
    const result = await run("mount", [], fakeSpawn(32, "mount error(13): Permission denied") as never);
    expect(result).toEqual({ ok: false, error: "mount error(13): Permission denied" });
  });

  it("reports a command that could not be run at all", async () => {
    const result = await run("mount", [], fakeSpawn(null, "", new Error("ENOENT")) as never);
    expect(result).toEqual({ ok: false, error: "ENOENT" });
  });

  describe("a guest share, which is the arrangement to prefer", () => {
    const guest = { host: "nas", share: "Music", user: "" };

    it("is recognised by having no user", () => {
      expect(isGuest(guest)).toBe(true);
      expect(isGuest({ ...guest, user: "  " })).toBe(true);
      expect(isGuest({ ...guest, user: "pi" })).toBe(false);
    });

    // Without this cifs prompts for a password it will never be given, and the mount hangs.
    it("mounts with `guest` instead of a credentials file", () => {
      const options = mountOptions(guest, null);
      expect(options).toContain("guest");
      expect(options).not.toContain("credentials=");
    });

    it("is still read-only and still refuses to execute anything", () => {
      const options = mountOptions(guest, null);
      for (const flag of ["ro", "nosuid", "nodev", "noexec"]) {
        expect(options.split(",")).toContain(flag);
      }
    });

    // The whole point: a guest share has no password to write down, so there is no file to
    // leak and no window in which one exists.
    it("names no file on the command line", () => {
      const args = mountArgs(guest, "/mnt/shelf/1", null);
      expect(args.join(" ")).not.toMatch(/credentials|password/);
      expect(args).toContain("//nas/Music");
    });

    it("an empty user is valid, not a malformed share", () => {
      expect(() => validateShare(guest)).not.toThrow();
    });
  });

  describe("a share that insists on a login", () => {
    const withUser = { host: "nas", share: "Music", user: "pi" };

    it("still uses a credentials file and never the option list", () => {
      const options = mountOptions(withUser, "/tmp/.shelf-abc");
      expect(options).toContain("credentials=/tmp/.shelf-abc");
      expect(options).not.toContain("guest");
      expect(options).not.toMatch(/password/);
    });
  });
});