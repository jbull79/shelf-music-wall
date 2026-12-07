import { request } from "node:http";

export interface MountClient {
  mount(req: {
    id: number; host: string; share: string; user: string; password: string;
    domain?: string | undefined; subpath?: string | undefined;
  }): Promise<{ ok: boolean; path?: string; error?: string }>;
  unmount(id: number): Promise<{ ok: boolean; error?: string }>;
  test(req: {
    host: string; share: string; user: string; password: string;
    domain?: string | undefined; subpath?: string | undefined;
  }): Promise<{ ok: boolean; error?: string }>;
  status(): Promise<{ mounts: { id: number; path: string }[] }>;
}

/**
 * Talks to the privileged mount sidecar over its Unix socket.
 *
 * The socket is the whole interface, and deliberately: the process that can mount filesystems
 * is not the process that serves a web page to the house, and the only thing that crosses
 * between them is a small JSON message on a socket with no network surface.
 *
 * **A password passes through this function and must not be kept.** It is not logged, not
 * stored, and not retried -- a failed mount is reported to the person who typed it, who can
 * type it again.
 */
export function createMountClient(socketPath: string): MountClient {
  async function call<T>(path: string, body: unknown): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const payload = JSON.stringify(body ?? {});
      const req = request(
        { socketPath, path, method: "POST", headers: { "content-type": "application/json" } },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            try {
              resolve(JSON.parse(Buffer.concat(chunks).toString()) as T);
            } catch {
              reject(new Error("mount sidecar returned something that was not JSON"));
            }
          });
        },
      );
      // Never include the payload in an error: it holds the password.
      req.on("error", (e) => reject(new Error(`mount sidecar unreachable: ${e.message}`)));
      req.end(payload);
    });
  }

  return {
    mount: (req) => call("/mount", req),
    unmount: (id) => call("/unmount", { id }),
    test: (req) => call("/test", req),
    status: () => call<{ mounts: { id: number; path: string }[] }>("/status", {}),
  };
}
