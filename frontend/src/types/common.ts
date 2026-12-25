/** The API's envelope and paging: shared by every screen. */
export type SortDir = "asc" | "desc";

export interface PaginationMeta {
  page: number;
  per_page: number;
  total: number;
  total_pages: number;
  sort: string;
  dir: SortDir;
}

export interface ApiEnvelope<T> {
  success: boolean;
  message?: string;
  data: T;
  pagination?: PaginationMeta;
}

/** A list endpoint's envelope; `summary` carries tab counts and totals for the same filters. */
export interface ApiListEnvelope<T, S = unknown> {
  success: boolean;
  message?: string;
  data: T[];
  pagination: PaginationMeta;
  summary?: S;
}

export const PAGE_SIZES = [25, 50, 75, 100, 200] as const;
export const DEFAULT_PAGE_SIZE = 25;
