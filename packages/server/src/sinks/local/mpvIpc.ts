import { connect, type Socket } from "node:net";

export interface MpvIpc {
  command(...args: unknown[]): Promise<unknown>;
  observe(name: string): void;
  on(event: "property", cb: (name: string, value: unknown) => void): void;
  on(event: "event", cb: (name: string, data: Record<string, unknown>) => void): void;
  on(event: "close", cb: () => void): void;
  close(): void;
}

/**
 * mpv's JSON IPC: one JSON object per line each way. Commands carry a request_id and get a reply
 * with the same id; property observations and events arrive unasked.
 */
export async function connectMpvIpc(socketPath: string, opts: { attempts?: number; delayMs?: number; commandTimeoutMs?: number } = {}): Promise<MpvIpc> {
  const attempts = opts.attempts ?? 50; const delayMs = opts.delayMs ?? 100; const timeoutMs = opts.commandTimeoutMs ?? 5000;
  let sock: Socket | null = null;
  // mpv creates the socket a moment after it starts; retry until it exists.
  for (let i = 0; i < attempts && !sock; i++) {
    sock = await new Promise<Socket | null>((resolve) => {
      const s = connect(socketPath);
      s.once("connect", () => resolve(s));
      s.once("error", () => resolve(null));
    });
    if (!sock) await new Promise((r) => setTimeout(r, delayMs));
  }
  if (!sock) throw new Error(`mpv IPC socket never appeared at ${socketPath}`);
  const s = sock;

  let nextId = 1; let buf = ""; let observeId = 1;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  const listeners = { property: [] as ((n: string, v: unknown) => void)[], event: [] as ((n: string, d: Record<string, unknown>) => void)[], close: [] as (() => void)[] };

  s.on("data", (d) => {
    buf += d.toString();
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
      if (!line.trim()) continue;
      let msg: Record<string, unknown>;
      try { msg = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
      if (typeof msg.request_id === "number" && pending.has(msg.request_id)) {
        const p = pending.get(msg.request_id)!; pending.delete(msg.request_id); clearTimeout(p.timer);
        if (msg.error === "success") p.resolve(msg.data); else p.reject(new Error(String(msg.error)));
      } else if (msg.event === "property-change") {
        for (const cb of listeners.property) cb(String(msg.name), msg.data);
      } else if (typeof msg.event === "string") {
        for (const cb of listeners.event) cb(msg.event, msg);
      }
    }
  });
  s.on("close", () => {
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error("mpv went away")); }
    pending.clear();
    for (const cb of listeners.close) cb();
  });
  s.on("error", () => { /* close follows */ });

  return {
    command: (...args) => new Promise((resolve, reject) => {
      if (s.destroyed || !s.writable) { reject(new Error("mpv went away")); return; }
      const id = nextId++;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error("mpv did not answer")); }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      s.write(JSON.stringify({ command: args, request_id: id }) + "\n");
    }),
    observe: (name) => { s.write(JSON.stringify({ command: ["observe_property", observeId++, name] }) + "\n"); },
    on: ((event: keyof typeof listeners, cb: never) => { (listeners[event] as unknown[]).push(cb); }) as MpvIpc["on"],
    close: () => s.destroy(),
  };
}
