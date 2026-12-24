import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";

/**
 * The record behind a drawer: loads `${path}/${id}` when an id is set, with a
 * stale-response guard and reload() for after an action.
 */
export function useRecord<T>(path: string, id: number | null) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const reload = useCallback(async () => {
    if (!id) { setData(null); return; }
    const mine = ++seq.current;
    setLoading(true);
    try {
      const res = await api.get<T>(`${path}/${id}`);
      if (mine === seq.current) { setData(res.data); setError(null); }
    } catch (e) {
      if (mine === seq.current) setError(errorMessage(e));
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [path, id]);

  useEffect(() => {
    setData(null);
    void reload();
  }, [reload]);

  return { data, loading, error, reload, setData };
}

/** Load once (a reference list for a form); reload() to refresh. */
export function useFetch<T>(path: string | null, params?: Record<string, string | number | boolean | undefined | null>) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = path ? path + JSON.stringify(params ?? {}) : "";
  const seq = useRef(0);
  const reload = useCallback(async () => {
    if (!path) return;
    const mine = ++seq.current;
    setLoading(true);
    try {
      const res = await api.get<T>(path, params as never);
      if (mine === seq.current) { setData(res.data); setError(null); }
    } catch (e) {
      if (mine === seq.current) { setData(null); setError(errorMessage(e)); }
    } finally {
      if (mine === seq.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => { void reload(); }, [reload]);
  return { data, loading, error, reload };
}
