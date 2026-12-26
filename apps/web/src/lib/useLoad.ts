import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from './api.ts';

/** Loads JSON from our API and keeps loading, error and reload in one place. */
export function useLoad<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((x) => x + 1), []);
  useEffect(() => {
    if (!path) return;
    let alive = true;
    api<T>('GET', path)
      .then((d) => { if (alive) { setData(d); setError(null); } })
      .catch((e: unknown) => { if (alive) setError(e instanceof ApiError ? e : new ApiError(0, 'ERROR', 'Could not load this page.')); });
    return () => { alive = false; };
  }, [path, tick]);
  return { data, error, reload, setData };
}
