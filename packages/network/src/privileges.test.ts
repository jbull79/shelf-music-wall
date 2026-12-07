import { describe, expect, it } from "vitest";
import { dropPrivileges, type ProcessIds } from "./privileges.js";

function fake(startUid: number, stick = false) {
  const calls: string[] = [];
  let uid = startUid;
  const p: ProcessIds = {
    getuid: () => uid,
    setgroups: (g) => { calls.push(`setgroups(${g.join(",")})`); },
    setgid: (g) => { calls.push(`setgid(${g})`); },
    setuid: (u) => { calls.push(`setuid(${u})`); if (!stick) uid = u; },
  };
  return { p, calls };
}

describe("dropPrivileges", () => {
  it("clears groups, then gid, then uid", () => {
    const { p, calls } = fake(0);
    expect(dropPrivileges(1000, 1000, p)).toBe(true);
    expect(calls).toEqual(["setgroups()", "setgid(1000)", "setuid(1000)"]);
  });
  it("does nothing when not root", () => {
    const { p, calls } = fake(1000);
    expect(dropPrivileges(1000, 1000, p)).toBe(false);
    expect(calls).toEqual([]);
  });
  it("throws if still root afterwards", () => {
    const { p } = fake(0, true);
    expect(() => dropPrivileges(1000, 1000, p)).toThrow(/still root/);
  });
});
