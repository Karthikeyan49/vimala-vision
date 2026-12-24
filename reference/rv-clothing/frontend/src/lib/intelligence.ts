import { inr, inrCompact } from "@/lib/format";

export type ChartFormat =
  | "money"
  | "metres"
  | "pieces"
  | "sets"
  | "percent"
  | "count"
  | "days"
  | "km"
  | "number"
  | "qty"
  | "text";

export interface ChartSeries {
  key: string;
  label: string;
  color?: string;
}

export interface ChartSpec {
  type: "bars" | "columns" | "line" | "donut";
  title?: string;
  format?: ChartFormat;
  data: Record<string, unknown>[];
  series?: ChartSeries[];
}

export interface CardColumn {
  key: string;
  label: string;
  format?: ChartFormat;
}

export interface ExtraTable {
  title: string;
  columns: CardColumn[];
  rows: Record<string, unknown>[];
}

export interface DataCard {
  tool: string;
  title: string;
  summary: string;
  figures?: Record<string, number | string | null>;
  formats?: Record<string, ChartFormat>;
  columns?: CardColumn[];
  rows?: Record<string, unknown>[];
  extra?: ExtraTable[];
  chart?: ChartSpec;
  chart2?: ChartSpec;
  open?: string;
  denied?: boolean;
}

export interface ChatLink {
  label: string;
  to: string;
  code?: string | null;
}

export interface ChatReply {
  text: string;
  cards: DataCard[];
  followups: string[];
  links?: ChatLink[];
  source?: string;
  ai?: boolean;
  plain?: boolean;
  note?: string | null;
  layout?: "dashboard" | null;
  view?: "donut" | "columns" | "bars" | "line" | "chart" | null;
  table?: boolean;
  denied?: string[];
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  cards?: DataCard[];
  followups?: string[];
  links?: ChatLink[];
  plain?: boolean;
  note?: string | null;
  layout?: "dashboard" | null;
  view?: ChatReply["view"];
  table?: boolean;
  at: string;
}

export interface QuickItem {
  label: string;
  tool?: string;
  args?: Record<string, unknown>;
}

export interface QuickGroup {
  group: string;
  items: QuickItem[];
}

export interface AreaInfo {
  key: string;
  label: string;
  description: string;
  allowed: boolean;
}

export interface StatusResponse {
  ai: boolean;
  /** Plain mode: the saved AI keys are kept but nothing goes out. */
  offline?: boolean;
  keys: number;
  server_keys: string[];
  can_manage: boolean;
  tools: { name: string; description: string }[];
  areas: AreaInfo[];
  quick: QuickGroup[];
}

export interface InsightMitigation {
  steps?: string[];
  expected_outcome?: string;
  timeline?: string;
  cost_effort?: string;
  severity?: string;
  impact_if_ignored?: string;
}

export interface InsightImprovement {
  suggestions?: string[];
  performance_impact?: {
    if_we_do?: string;
    then_improves?: string;
    by_percentage?: string;
  };
  timeline?: string;
  before_after?: {
    before?: string;
    after?: string;
  };
}

export interface InsightMetric {
  current_value?: string;
  target_value?: string;
  trend?: "improving" | "declining" | "stable" | string;
  how_to_improve?: string[];
  projected_impact?: {
    if_we_do?: string;
    metric_becomes?: string;
    additional_benefits?: string;
  };
  projected_timeline?: string;
}

export interface InsightItem {
  title: string;
  detail: string;
  mitigation?: InsightMitigation;
  improvement?: InsightImprovement;
  metric?: InsightMetric;
}

export interface InsightsResult {
  area?: string;
  headline?: string;
  recommendations: InsightItem[];
  criticalIssues: InsightItem[];
  improvements: InsightItem[];
  performanceMetrics: InsightItem[];
  generatedAt?: string;
  cached?: boolean;
  plain?: boolean;
  note?: string;
  checked?: boolean;
  left_out?: number;
}

export interface Signal {
  level: "critical" | "warning" | "info" | "good";
  title: string;
  detail: string;
  to?: string;
}

/** The four theme colours first (navy leads); the rest only for a chart with more than four parts. */
export const CHART_COLORS = [
  "var(--viz-1)",
  "var(--viz-2)",
  "var(--viz-3)",
  "var(--viz-4)",
  "#7c3aed",
  "#dc2626",
  "#0f766e",
  "#db2777",
];

function trimNum(n: number, decimals = 2): string {
  const s = n.toFixed(decimals).replace(/\.?0+$/, "");
  const [whole, dec] = s.split(".");
  const w = Number(whole).toLocaleString("en-IN");
  return dec ? `${w}.${dec}` : w;
}

/** Formats a chart or figure value according to its unit/format. */
export function fmtValue(v: unknown, format?: ChartFormat, compact = false, rowUnit?: string): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "string" && isNaN(Number(v))) return v;
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  switch (format) {
    case "money":
      return compact ? inrCompact(n) : inr(n, 0);
    case "metres":
      return `${trimNum(n, 2)} m`;
    case "pieces":
      return `${trimNum(n, 0)} ${n === 1 ? "pc" : "pcs"}`;
    case "sets":
      return `${trimNum(n, 2)} ${n === 1 ? "set" : "sets"}`;
    case "qty": {
      const u = rowUnit === "m" ? "m" : rowUnit === "set" ? (n === 1 ? "set" : "sets") : n === 1 ? "pc" : "pcs";
      return `${trimNum(n, 2)} ${u}`;
    }
    case "percent":
      return `${trimNum(n, 1)}%`;
    case "days":
      return `${trimNum(n, 1)} d`;
    case "km":
      return `${trimNum(n, 1)} km`;
    case "count":
    case "number":
      return trimNum(n, 2);
    default:
      return typeof v === "number" ? trimNum(n, 2) : String(v);
  }
}

export function fmtFigure(label: string, value: unknown, formats?: Record<string, ChartFormat>): string {
  const fmt = formats?.[label];
  if (fmt) return fmtValue(value, fmt, false);
  const k = label.toLowerCase();
  if (typeof value === "number") {
    if (k.includes("%") || k.includes("percent") || k.includes("share")) return `${trimNum(value, 1)}%`;
    if (k.includes("metre") || k.endsWith(" m")) return `${trimNum(value, 2)} m`;
    if (k.includes("piece")) return `${trimNum(value, 0)} pcs`;
    if (k.includes("set")) return `${trimNum(value, 2)} sets`;
    if (k.includes("km") || k.includes("distance")) return `${trimNum(value, 1)} km`;
    if (
      k.includes("sales") ||
      k.includes("amount") ||
      k.includes("owe") ||
      k.includes("paid") ||
      k.includes("collected") ||
      k.includes("cash") ||
      k.includes("upi") ||
      k.includes("overdue") ||
      k.includes("balance") ||
      k.includes("due") ||
      k.includes("value")
    ) {
      return inr(value);
    }
  }
  return fmtValue(value, "number", false);
}
