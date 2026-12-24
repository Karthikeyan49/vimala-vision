/**
 * the business — report builder, curated reports and module dashboards.
 *
 * These mirror api/helpers/ReportCatalog.php and ReportEngine.php exactly. When
 * a field is added to a dataset there is nothing to change here: the engine
 * describes its own output on every response (`columns` carries key, label and
 * type), so the table renderer is driven by data rather than by a per-report
 * component. That is the whole reason one screen can render forty reports.
 */

/** What a value is, which decides how it is formatted and aligned. */
export type FieldType =
  | "text" | "number" | "money" | "percent" | "date" | "datetime" | "enum" | "bool";

/** A column the engine returned, with everything needed to render it. */
export interface ReportColumn {
  key: string;
  label: string;
  type: FieldType;
  /** `group` and `measure` on a summary; `field` on a detail list. */
  role: "field" | "group" | "measure";
}

/** One row. Keys are column keys; the engine has already cast the values. */
export type ReportRow = Record<string, string | number | boolean | null>;

// ── the catalogue ───────────────────────────────────────────────────────────

export interface CatalogField {
  key: string;
  label: string;
  type: FieldType;
  options: string[] | null;
  groupable: boolean;
  filterable: boolean;
}

export interface CatalogMeasure {
  key: string;
  label: string;
  type: FieldType;
}

export interface CatalogDataset {
  key: string;
  label: string;
  blurb: string;
  module: string;
  fields: CatalogField[];
  measures: CatalogMeasure[];
  date_fields: Array<{ key: string; label: string }>;
  default_date: string;
  default_columns: string[];
}

export interface CatalogResponse {
  datasets: CatalogDataset[];
  categories: Record<string, string>;
  ranges: RangeKey[];
  page_sizes: number[];
  max_rows: number;
  /** Catalogue self-check problems. Populated in development only. */
  issues: string[];
}

// ── definitions ─────────────────────────────────────────────────────────────

export type FilterOp =
  | "eq" | "ne" | "gt" | "gte" | "lt" | "lte"
  | "contains" | "starts" | "ends"
  | "in" | "not_in" | "between"
  | "is_null" | "not_null";

export interface ReportFilter {
  field: string;
  op: FilterOp;
  value: string | number | boolean | null | Array<string | number>;
}

export type RangeKey =
  | "today" | "yesterday" | "last_7_days" | "last_30_days" | "last_90_days"
  | "last_365_days" | "this_month" | "last_month" | "this_quarter"
  | "this_year" | "last_year" | "all_time" | "custom";

/**
 * A report, in the only form that exists.
 *
 * A curated preset, a saved report and something built by hand in the UI are all
 * this shape — which is what makes "open this preset in the builder and change
 * it" work without a conversion step anywhere.
 */
export interface ReportDefinition {
  dataset: string;
  columns?: string[];
  group_by?: string[];
  measures?: string[];
  filters?: ReportFilter[];
  date_field?: string;
  range?: RangeKey;
  from?: string;
  to?: string;
  sort?: string;
  dir?: "asc" | "desc";
  page?: number;
  per_page?: number | "all";
}

// ── results ─────────────────────────────────────────────────────────────────

export interface ReportWindow {
  field: string;
  label: string;
  range: RangeKey;
  from: string | null;
  to: string | null;
}

export interface ReportResult {
  mode: "detail" | "summary";
  dataset: string;
  dataset_label: string;
  columns: ReportColumn[];
  rows: ReportRow[];
  /** Grand totals for a grouped report — computed server-side, never summed here. */
  totals: ReportRow | null;
  window: ReportWindow;
  applied: {
    filters: Array<{ field: string; label: string; op: FilterOp; value: unknown }>;
    sort: string;
    dir: "asc" | "desc";
    group_by: string[];
  };
  pagination: { page: number; per_page: number; total: number; total_pages: number };
  /** Present when a preset produced this. */
  preset?: { key: string; name: string; why: string; category: string };
  /** Present when a saved report produced this. */
  saved_report?: { id: number; name: string; description: string };
  /** Export only: true when MAX_ROWS cut the file short. */
  truncated?: boolean;
}

// ── curated library ─────────────────────────────────────────────────────────

export interface PresetSummary {
  key: string;
  name: string;
  category: string;
  category_label: string;
  why: string;
  /**
   * The one line a card shows — the first sentence of `why`, or a shorter one
   * the preset writes for itself. `why` in full belongs on the report, not in a
   * grid of forty-four tiles.
   */
  lede: string;
  dataset: string;
  dataset_label: string;
  module: string | null;
  is_summary: boolean;
}

export interface PresetDetail {
  key: string;
  name: string;
  category: string;
  why: string;
  definition: ReportDefinition;
}

// ── saved reports ───────────────────────────────────────────────────────────

export interface SavedReport {
  id: number;
  name: string;
  description: string;
  dataset: string;
  dataset_label: string;
  preset_key: string | null;
  owner_user_id: number;
  owner_name: string;
  is_shared: boolean;
  is_pinned: boolean;
  is_mine: boolean;
  run_count: number;
  last_run_at: string | null;
  created_at: string | null;
  updated_at: string | null;
  /** Only returned when one report is fetched, not on the list. */
  definition?: ReportDefinition | null;
}

// ── dashboards ──────────────────────────────────────────────────────────────

/** How a card reads at a glance. Semantic, never a colour name. */
export type CardTone = "good" | "warn" | "bad" | "neutral";

export interface DashboardCard {
  key: string;
  label: string;
  value: number | string | null;
  type: FieldType | "hours";
  sub: string | null;
  tone: CardTone;
  /** The curated report this number came from — makes every tile drillable. */
  preset: string | null;
}

export interface DashboardSeries {
  key: string;
  label: string;
  why: string;
  columns: ReportColumn[];
  rows: ReportRow[];
  definition: ReportDefinition;
}

export interface DashboardTable {
  key: string;
  label: string;
  why: string;
  preset: string | null;
  columns: ReportColumn[];
  rows: ReportRow[];
  total: number;
}

export interface DashboardSection {
  key: string;
  label: string;
  blurb: string;
  icon: string;
  cards: DashboardCard[];
  series: DashboardSeries[];
  tables: DashboardTable[];
}

export interface DashboardLink {
  key: string;
  label: string;
  blurb: string;
  icon: string;
  /** True when the role does not open on this one but may still reach it. */
  secondary?: boolean;
}

export interface ModuleListResponse {
  role: string;
  role_label: string;
  default: string | null;
  dashboards: DashboardLink[];
}

export interface RoleDashboardResponse {
  role: string;
  role_label: string;
  heading: { title: string; blurb: string };
  headline: DashboardCard[];
  sections: DashboardSection[];
  more: DashboardLink[];
}
