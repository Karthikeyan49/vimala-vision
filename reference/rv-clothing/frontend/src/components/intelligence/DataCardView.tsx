import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { BarChart3, ChevronDown, ChevronUp, ExternalLink, PieChart, Table as TableIcon, TrendingUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AiChart } from "@/components/intelligence/AiChart";
import { AiMark } from "@/components/intelligence/AiMark";
import { fmtFigure, fmtValue, type CardColumn, type ChartSpec, type ChatReply, type DataCard } from "@/lib/intelligence";

const CHART_CHOICES: { type: ChartSpec["type"]; label: string; icon: typeof BarChart3 }[] = [
  { type: "bars", label: "Bars", icon: BarChart3 },
  { type: "columns", label: "Columns", icon: BarChart3 },
  { type: "line", label: "Line", icon: TrendingUp },
  { type: "donut", label: "Pie", icon: PieChart },
];

function asChartType(spec: ChartSpec, type: ChartSpec["type"]): ChartSpec {
  if (spec.type === type) return spec;
  const key = spec.series?.[0]?.key || "value";
  const data = (spec.data || []).map((d) => ({ ...d, value: Number(d.value ?? d[key] ?? 0) }));
  return {
    ...spec,
    type,
    data,
    series: type === "line" ? spec.series || [{ key: "value", label: spec.title || "Value" }] : undefined,
  };
}

function defaultCols(rows: Record<string, unknown>[]): CardColumn[] {
  if (!rows.length) return [];
  return Object.keys(rows[0])
    .filter((k) => k !== "to" && k !== "unit")
    .map((k) => ({
      key: k,
      label: k.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
    }));
}

function renderCell(row: Record<string, unknown>, col: CardColumn): string {
  const v = row[col.key];
  if (col.format && col.format !== "text") {
    return fmtValue(v, col.format, false, typeof row.unit === "string" ? row.unit : undefined);
  }
  if (typeof v === "number") {
    const k = col.key.toLowerCase();
    if (k.includes("pct") || k.includes("share") || k.includes("percent")) return fmtValue(v, "percent");
    if (k.includes("metre") || k === "fabric" || k === "wastage") return fmtValue(v, "metres");
    if (k === "sets") return fmtValue(v, "sets");
    if (k === "qty" || k === "available" || k === "minimum" || k === "per_day") {
      return fmtValue(v, "qty", false, typeof row.unit === "string" ? row.unit : undefined);
    }
    if (
      k.includes("amount") ||
      k.includes("total") ||
      k.includes("value") ||
      k.includes("sales") ||
      k.includes("counter") ||
      k.includes("orders") ||
      k.includes("due") ||
      k.includes("owe") ||
      k.includes("cash") ||
      k.includes("upi") ||
      k.includes("balance") ||
      k.includes("pos")
    ) {
      return fmtValue(v, "money");
    }
  }
  return v === null || v === undefined || v === "" ? "—" : String(v);
}

function isNumericCol(col: CardColumn, rows: Record<string, unknown>[]): boolean {
  if (col.format && col.format !== "text") return true;
  return rows.some((r) => typeof r[col.key] === "number");
}

function TableBlock({
  columns,
  rows,
  onNavigate,
}: {
  columns: CardColumn[];
  rows: Record<string, unknown>[];
  onNavigate?: (to: string) => void;
}) {
  const cols = columns.length ? columns : defaultCols(rows);
  if (!cols.length || !rows.length) return null;
  return (
    <div className="overflow-x-auto rounded-lg border bg-background">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b bg-muted/40 text-left text-muted-foreground">
            {cols.map((c) => (
              <th key={c.key} className={`px-2.5 py-1.5 font-medium ${isNumericCol(c, rows) ? "text-right" : ""}`}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map((r, i) => {
            const to = typeof r.to === "string" ? r.to : "";
            return (
              <tr
                key={i}
                onClick={to && onNavigate ? () => onNavigate(to) : undefined}
                className={to && onNavigate ? "cursor-pointer hover:bg-muted/50" : "hover:bg-muted/20"}
              >
                {cols.map((c) => (
                  <td
                    key={c.key}
                    className={`px-2.5 py-1.5 ${isNumericCol(c, rows) ? "whitespace-nowrap text-right tabular-nums" : "max-w-[240px] truncate"}`}
                    title={!isNumericCol(c, rows) && (typeof r[c.key] === "string" || typeof r[c.key] === "number") ? String(r[c.key]) : undefined}
                  >
                    {renderCell(r, c)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Displays one BusinessData tool result card: KPI figures, interactive chart switcher, and tables. */
export function DataCardView({
  card,
  preferredView = null,
  startWithTable = false,
  compact = false,
}: {
  card: DataCard;
  preferredView?: ChatReply["view"];
  startWithTable?: boolean;
  compact?: boolean;
}) {
  const navigate = useNavigate();
  const baseChart = card.chart;
  const initialType: ChartSpec["type"] =
    preferredView && preferredView !== "chart" ? preferredView : baseChart?.type || "bars";
  const [chartType, setChartType] = useState<ChartSpec["type"]>(initialType);
  const [showTable, setShowTable] = useState(startWithTable || !baseChart);

  const figures = Object.entries(card.figures || {}).filter(([, v]) => v !== null && v !== undefined && v !== "");
  const rows = card.rows || [];
  const extras = card.extra || [];

  return (
    <div className="rounded-xl border bg-card/60 p-3.5 shadow-sm space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="text-xs font-semibold text-foreground">{card.title}</div>
          {card.summary && <div className="mt-0.5 text-xs text-muted-foreground">{card.summary}</div>}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {baseChart && (
            <div role="radiogroup" aria-label="Chart type" className="inline-flex rounded-md border border-input bg-muted/50 p-0.5">
              {CHART_CHOICES.map((ch) => {
                const Icon = ch.icon;
                const active = chartType === ch.type;
                return (
                  <button
                    key={ch.type}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setChartType(ch.type)}
                    className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 text-[11px] transition-colors ${
                      active
                        ? "bg-primary font-semibold text-primary-foreground shadow-sm"
                        : "font-medium text-muted-foreground hover:bg-background/80 hover:text-foreground"
                    }`}
                    title={`View as ${ch.label.toLowerCase()}`}
                  >
                    <Icon className="h-3 w-3" />
                    <span className="hidden sm:inline">{ch.label}</span>
                  </button>
                );
              })}
            </div>
          )}
          {rows.length > 0 && baseChart && (
            <Button
              type="button"
              size="sm"
              variant={showTable ? "default" : "outline"}
              onClick={() => setShowTable((s) => !s)}
              className="h-7 gap-1 px-2 text-xs"
            >
              <TableIcon className="h-3 w-3" />
              {showTable ? "Hide table" : `Table (${rows.length})`}
              {showTable ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </Button>
          )}
          {card.open && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => navigate(card.open!)}
              className="h-7 gap-1 px-2 text-xs"
            >
              Open <ExternalLink className="h-3 w-3" />
            </Button>
          )}
        </div>
      </div>

      {figures.length > 0 && (
        <div className={`grid gap-2 ${compact ? "grid-cols-2 sm:grid-cols-3" : "grid-cols-2 sm:grid-cols-4"}`}>
          {figures.map(([k, v]) => (
            <div key={k} className="rounded-lg border bg-background/70 px-2.5 py-2">
              <div className="truncate text-[11px] text-muted-foreground" title={k}>
                {k}
              </div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums">{fmtFigure(k, v, card.formats)}</div>
            </div>
          ))}
        </div>
      )}

      {baseChart && <AiChart spec={asChartType(baseChart, chartType)} tall={!compact && Boolean(preferredView)} />}
      {card.chart2 && !compact && <AiChart spec={card.chart2} />}

      {showTable && rows.length > 0 && (
        <TableBlock columns={card.columns || []} rows={rows} onNavigate={(to) => navigate(to)} />
      )}

      {extras.map((ex, i) =>
        ex.rows?.length ? (
          <div key={i} className="space-y-1.5">
            <div className="text-[11px] font-semibold text-muted-foreground">{ex.title}</div>
            <TableBlock columns={ex.columns || []} rows={ex.rows} onNavigate={(to) => navigate(to)} />
          </div>
        ) : null,
      )}
    </div>
  );
}

/** Multi-card dashboard layout when the user asks for a business dashboard. */
export function DashboardReply({
  text,
  cards,
  preferredView,
  startWithTable,
}: {
  text: string;
  cards: DataCard[];
  preferredView?: ChatReply["view"];
  startWithTable?: boolean;
}) {
  return (
    <div className="space-y-3">
      <div className="text-sm">
        <AiMark text={text} />
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        {cards.map((c, i) => (
          <div key={`${c.tool}-${i}`} className={i === 0 ? "lg:col-span-2" : ""}>
            <DataCardView card={c} preferredView={preferredView} startWithTable={startWithTable} compact={i > 0} />
          </div>
        ))}
      </div>
    </div>
  );
}
