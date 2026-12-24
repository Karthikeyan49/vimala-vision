import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type {
  CatalogResponse, ModuleListResponse, PresetDetail, PresetSummary,
  ReportDefinition, ReportResult, RoleDashboardResponse, DashboardSection, SavedReport,
} from "@/types/reporting";

/**
 * Transport for the report builder, the curated library and the dashboards.
 *
 * Running a report is a POST, not a GET, and that is deliberate rather than
 * incorrect REST: a definition with a dozen filters does not fit in a query
 * string, and the URL long enough to hold one gets truncated by the shared
 * hosting proxies this deploys behind. Overrides that DO fit — the date window,
 * the sort, the page — stay in the query string on the preset and saved-report
 * endpoints, so a link to "this report, last month" remains a link.
 */

type Params = Record<string, string | number | undefined>;

function qs(p?: Params): string {
  if (!p) return "";
  const clean = Object.entries(p)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => [k, String(v)] as [string, string]);
  return clean.length ? "?" + new URLSearchParams(clean).toString() : "";
}

/** Window and paging overrides a preset or saved report accepts without editing. */
export interface RunOverrides {
  range?: string;
  from?: string;
  to?: string;
  date_field?: string;
  sort?: string;
  dir?: "asc" | "desc";
  page?: number;
  per_page?: number | string;
}

export const reportBuilderApi = {
  /** What this login may report on. Cached by apiFetch's GET cache. */
  catalog: () =>
    apiFetch<ApiEnvelope<CatalogResponse>>("/admin/reports/builder/catalog"),

  /** The curated library index — names and reasons, no definitions. */
  presets: () =>
    apiFetch<ApiEnvelope<{ categories: Record<string, string>; presets: PresetSummary[] }>>(
      "/admin/reports/builder/presets",
    ),

  /** One preset's definition, for opening it in the builder. */
  preset: (key: string) =>
    apiFetch<ApiEnvelope<PresetDetail>>(`/admin/reports/builder/presets/${encodeURIComponent(key)}`),

  /**
   * Run a preset, optionally re-windowed.
   *
   * POST, because the route is POST. This sent a GET — apiFetch's default — so
   * every "Run now" on a curated report came back 405 and the whole preset
   * library was dead on arrival. The overrides stay in the query string: that is
   * where runPreset() reads them from ($request->query), so only the verb was
   * ever wrong.
   *
   * skipCache for the same reason the builder skips it — re-running with a new
   * window must not return the previous window's rows under the new heading.
   */
  runPreset: (key: string, overrides?: RunOverrides) =>
    apiFetch<ApiEnvelope<ReportResult>>(
      `/admin/reports/builder/presets/${encodeURIComponent(key)}/run${qs(overrides as Params)}`,
      { method: "POST", skipCache: true },
    ),

  /** Run a definition built in the UI. */
  run: (definition: ReportDefinition) =>
    apiFetch<ApiEnvelope<ReportResult>>("/admin/reports/builder/run", {
      method: "POST",
      body: JSON.stringify(definition),
      // A report is a read, but it is a read that changes with every keystroke in
      // the builder. Caching it would show the previous filter's rows under the
      // new filter's heading, which is the one thing a report must never do.
      skipCache: true,
    }),

  /**
   * Every matching row, ignoring paging — for the Export dialog.
   *
   * Exporting the page on screen produces a file that looks complete and is not.
   * `truncated` on the result says when the server's row ceiling bit.
   */
  export: (definition: ReportDefinition) =>
    apiFetch<ApiEnvelope<ReportResult>>("/admin/reports/builder/export", {
      method: "POST",
      body: JSON.stringify(definition),
      skipCache: true,
    }),

  savedList: () =>
    apiFetch<ApiEnvelope<{ reports: SavedReport[] }>>("/admin/reports/builder/saved"),

  savedGet: (id: number) =>
    apiFetch<ApiEnvelope<SavedReport>>(`/admin/reports/builder/saved/${id}`),

  savedCreate: (body: {
    name: string; description?: string; definition: ReportDefinition;
    preset_key?: string | null; is_shared?: boolean; is_pinned?: boolean;
  }) =>
    apiFetch<ApiEnvelope<SavedReport>>("/admin/reports/builder/saved", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  savedUpdate: (id: number, body: Partial<{
    name: string; description: string; definition: ReportDefinition;
    is_shared: boolean; is_pinned: boolean;
  }>) =>
    apiFetch<ApiEnvelope<SavedReport>>(`/admin/reports/builder/saved/${id}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),

  savedRemove: (id: number) =>
    apiFetch<ApiEnvelope<null>>(`/admin/reports/builder/saved/${id}`, { method: "DELETE" }),

  savedRun: (id: number, overrides?: RunOverrides) =>
    apiFetch<ApiEnvelope<ReportResult>>(
      `/admin/reports/builder/saved/${id}/run${qs(overrides as Params)}`,
      { method: "POST", skipCache: true },
    ),
};

export const moduleDashboardApi = {
  /** Which dashboards this login has, and which one their role opens on. */
  list: () =>
    apiFetch<ApiEnvelope<ModuleListResponse>>("/admin/mptv/dashboard/modules"),

  /** One module dashboard. `months` is 3 or 12 — the server clamps it. */
  module: (key: string, months?: number) =>
    apiFetch<ApiEnvelope<DashboardSection>>(
      `/admin/mptv/dashboard/module/${encodeURIComponent(key)}${qs({ months })}`,
    ),

  /** The caller's role dashboard, with its first two sections already built. */
  role: (months?: number) =>
    apiFetch<ApiEnvelope<RoleDashboardResponse>>(`/admin/mptv/dashboard/role${qs({ months })}`),
};
