import type { Act } from "./RemoteApp.js";

/** Runs `p` through `act` (which reports a failure itself) and says whether it worked. */
export async function worked(act: Act, p: Promise<unknown>, done?: string): Promise<boolean> {
  let ok = false;
  await act(p.then((r) => { ok = true; return r; }), done);
  return ok;
}
