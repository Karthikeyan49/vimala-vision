import { apiFetch, qs } from "./client";
import type { ApiEnvelope } from "@/types/common";

/** One hit of GET /search — items, contacts, schools and documents this user may open. */
export interface SearchHit {
  group: string;
  title: string;
  subtitle: string;
  url: string;
  exact?: boolean;
}

/** Below this the server returns nothing. */
export const SEARCH_MIN_CHARS = 2;

export const searchApi = {
  /** Never cached; abortable per keystroke. */
  global: async (q: string, signal?: AbortSignal): Promise<SearchHit[]> => {
    const res = await apiFetch<ApiEnvelope<SearchHit[] | null>>(`/search${qs({ q })}`, { skipCache: true, signal });
    return res?.data ?? [];
  },
};
