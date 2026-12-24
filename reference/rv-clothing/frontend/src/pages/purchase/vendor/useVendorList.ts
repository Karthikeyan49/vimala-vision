import { useEffect, useState } from "react";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import type { ApiListEnvelope } from "@/types/common";

/** Keep totals beside paged rows, and surface an API failure instead of showing a misleading empty list. */
export function useVendorList<T, S = Record<string, number>>(path: string, filters: Record<string, string> = {}) {
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<ApiListEnvelope<T, S> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const key = JSON.stringify(filters);
  useEffect(() => { setPage(1); }, [path, key]);
  useEffect(() => {
    let live = true;
    setLoading(true); setResult(null); setError(null);
    api.get<T[]>(path, { ...JSON.parse(key), page, per_page: 25 }).then((r) => {
      if (live) setResult(r as unknown as ApiListEnvelope<T, S>);
    }).catch((e) => { if (live) setError(errorMessage(e)); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [path, key, page, nonce]);
  return { rows: result?.data ?? [], summary: result?.summary, loading, error, page, setPage,
    pages: result?.pagination?.total_pages ?? 1, total: result?.pagination?.total ?? 0, reload: () => setNonce((n) => n + 1), result };
}
