/** The process functions the drop uses, injectable so it is testable without being root. */
export interface ProcessIds {
  getuid(): number;
  setgroups(groups: number[]): void;
  setgid(gid: number): void;
  setuid(uid: number): void;
}

/**
 * Give up root. Started as root only so the socket can be created and chowned to the server's uid;
 * NetworkManager and tailscaled are then spoken to as an ordinary user: a polkit rule and
 * tailscale's operator setting (scripts/install.sh) grant uid 1000 what Settings needs.
 * Order matters: groups and gid must go while still privileged, uid last. Not root to begin with
 * (dev, tests) is a no-op. Throws if root is somehow still held afterwards.
 */
export function dropPrivileges(uid: number, gid: number, p: ProcessIds = process as unknown as ProcessIds): boolean {
  if (p.getuid() !== 0) return false;
  p.setgroups([]);
  p.setgid(gid);
  p.setuid(uid);
  if (p.getuid() === 0) throw new Error("still root after dropping privileges");
  return true;
}
