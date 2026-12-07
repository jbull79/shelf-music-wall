import { useCallback, useEffect, useState } from "react";

/** Loaded once per session, shared across screens; `reload` refetches. Browsing is read-mostly. */
const cache = new Map<string, unknown>();

export function useLoad<T>(key: string, load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(() => (cache.get(key) as T | undefined) ?? null);
  const [error, setError] = useState(false);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (nonce === 0 && cache.has(key)) return undefined;
    let live = true;
    setError(false);
    load().then((v) => { cache.set(key, v); if (live) setData(v); }).catch(() => { if (live) setError(true); });
    return () => { live = false; };
    // `load` is recreated each render; the key identifies it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { data, error, reload };
}
