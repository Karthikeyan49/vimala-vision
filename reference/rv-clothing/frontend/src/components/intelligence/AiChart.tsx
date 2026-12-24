import { CHART_COLORS, fmtValue, type ChartFormat, type ChartSeries, type ChartSpec } from "@/lib/intelligence";

function LinePlot({
  data,
  series,
  format,
  height = 180,
}: {
  data: Record<string, unknown>[];
  series: ChartSeries[];
  format?: ChartFormat;
  height?: number;
}) {
  const w = 560;
  const h = height;
  const padL = 54;
  const padR = 16;
  const padT = 14;
  const padB = 28;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const allVals: number[] = [];
  for (const d of data) {
    for (const s of series) {
      const v = Number(d[s.key] ?? 0);
      if (Number.isFinite(v)) allVals.push(v);
    }
  }
  const maxVal = Math.max(...allVals, 1);
  const ticks = [0, 0.5, 1];
  const xAt = (i: number) => (data.length <= 1 ? padL + plotW / 2 : padL + (i / (data.length - 1)) * plotW);
  const yAt = (v: number) => padT + plotH - (Math.max(0, v) / maxVal) * plotH;

  return (
    <div>
      {series.length > 1 && (
        <div className="mb-2 flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
          {series.map((s, idx) => (
            <span key={s.key} className="inline-flex items-center gap-1.5">
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ background: s.color || CHART_COLORS[idx % CHART_COLORS.length] }}
              />
              {s.label}
            </span>
          ))}
        </div>
      )}
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full overflow-visible select-none">
        {ticks.map((t) => {
          const y = padT + plotH * (1 - t);
          return (
            <g key={t}>
              <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="currentColor" className="text-border" strokeDasharray="3 3" />
              <text x={padL - 6} y={y + 3} textAnchor="end" className="fill-muted-foreground text-[10px]">
                {fmtValue(maxVal * t, format, true)}
              </text>
            </g>
          );
        })}
        {series.map((s, sIdx) => {
          const color = s.color || CHART_COLORS[sIdx % CHART_COLORS.length];
          const pts = data.map((d, i) => ({ x: xAt(i), y: yAt(Number(d[s.key] ?? 0)), v: Number(d[s.key] ?? 0), label: String(d.label ?? "") }));
          if (!pts.length) return null;
          const linePath = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
          const areaPath = `${linePath} L${pts[pts.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${pts[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`;
          return (
            <g key={s.key}>
              {sIdx === 0 && <path d={areaPath} fill={color} fillOpacity={0.1} />}
              <path d={linePath} fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
              {pts.map((p, i) => (
                <circle key={i} cx={p.x} cy={p.y} r={3.2} fill={color}>
                  <title>{`${p.label} · ${s.label}: ${fmtValue(p.v, format, false)}`}</title>
                </circle>
              ))}
            </g>
          );
        })}
        {data.map((d, i) => {
          const step = data.length > 10 ? Math.ceil(data.length / 6) : 1;
          if (i % step !== 0 && i !== data.length - 1) return null;
          return (
            <text key={i} x={xAt(i)} y={h - 6} textAnchor="middle" className="fill-muted-foreground text-[10px]">
              {String(d.label ?? "")}
            </text>
          );
        })}
      </svg>
    </div>
  );
}

function DonutPlot({
  data,
  format,
  size = 136,
}: {
  data: { label: string; value: number; color: string }[];
  format?: ChartFormat;
  size?: number;
}) {
  const total = data.reduce((s, d) => s + Math.max(0, d.value), 0);
  const r = size / 2 - 14;
  const c = 2 * Math.PI * r;
  let offset = 0;

  return (
    <div className="flex flex-wrap items-center gap-4">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" className="text-muted/50" strokeWidth={18} />
        {total > 0 &&
          data.map((d, i) => {
            const frac = Math.max(0, d.value) / total;
            const len = frac * c;
            const dashOffset = -offset;
            offset += len;
            return (
              <circle
                key={i}
                cx={size / 2}
                cy={size / 2}
                r={r}
                fill="none"
                stroke={d.color}
                strokeWidth={18}
                strokeDasharray={`${len} ${c - len}`}
                strokeDashoffset={dashOffset}
                transform={`rotate(-90 ${size / 2} ${size / 2})`}
              >
                <title>{`${d.label}: ${fmtValue(d.value, format, false)} (${Math.round(frac * 100)}%)`}</title>
              </circle>
            );
          })}
        <text x={size / 2} y={size / 2 - 3} textAnchor="middle" className="fill-foreground text-[11px] font-semibold">
          {fmtValue(total, format, true)}
        </text>
        <text x={size / 2} y={size / 2 + 11} textAnchor="middle" className="fill-muted-foreground text-[9px]">
          Total
        </text>
      </svg>
      <div className="min-w-[160px] flex-1 space-y-1.5 text-xs">
        {data.map((d, i) => {
          const pct = total > 0 ? Math.round((d.value / total) * 100) : 0;
          return (
            <div key={i} className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 truncate">
                <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: d.color }} />
                <span className="truncate" title={String(d.label)}>{d.label}</span>
              </span>
              <span className="shrink-0 font-medium tabular-nums text-muted-foreground">
                {fmtValue(d.value, format, true)} ({pct}%)
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Pure SVG / CSS business chart (bars, columns, line, donut) — no external chart library. */
export function AiChart({ spec, tall = false }: { spec: ChartSpec; tall?: boolean }) {
  const data = (spec.data || []).filter((d) => Number(d.value ?? d.total ?? 0) !== 0 || spec.type === "line");
  if (!data.length) return null;

  return (
    <div className="rounded-lg border bg-background/60 p-3">
      {spec.title && <div className="mb-2.5 text-xs font-semibold text-muted-foreground">{spec.title}</div>}

      {spec.type === "line" && (
        <LinePlot
          data={data}
          height={tall ? 220 : 170}
          format={spec.format}
          series={
            spec.series?.length
              ? spec.series.map((s, i) => ({ ...s, color: s.color || CHART_COLORS[i % CHART_COLORS.length] }))
              : [{ key: "value", label: spec.title || "Value", color: CHART_COLORS[0] }]
          }
        />
      )}

      {spec.type === "donut" && (
        <DonutPlot
          size={tall ? 156 : 132}
          format={spec.format}
          data={data.slice(0, 7).map((d, i) => ({
            label: String(d.label ?? ""),
            value: Number(d.value ?? 0),
            color: CHART_COLORS[i % CHART_COLORS.length],
          }))}
        />
      )}

      {spec.type === "bars" &&
        (() => {
          const rows = data.slice(0, tall ? 12 : 8);
          const max = Math.max(...rows.map((d) => Math.abs(Number(d.value ?? 0))), 1);
          const total = rows.reduce((s, d) => s + Math.max(0, Number(d.value ?? 0)), 0);
          return (
            <div className="space-y-2">
              {rows.map((d, i) => {
                const v = Number(d.value ?? 0);
                const w = Math.max(3, Math.round((Math.abs(v) / max) * 100));
                const share = total > 0 && rows.length > 1 ? Math.round((Math.max(0, v) / total) * 100) : null;
                return (
                  <div key={`${String(d.label)}-${i}`} className="text-xs">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate font-medium" title={String(d.label ?? "")}>{String(d.label ?? "")}</span>
                      <span className="shrink-0 tabular-nums text-muted-foreground">
                        <span className="font-semibold text-foreground">{fmtValue(v, spec.format, false)}</span>
                        {share !== null && <span className="ml-1 text-[11px]">({share}%)</span>}
                      </span>
                    </div>
                    <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted/60">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{ width: `${w}%`, background: CHART_COLORS[i % CHART_COLORS.length] }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })()}

      {spec.type === "columns" &&
        (() => {
          const rows = data.slice(-16);
          const max = Math.max(...rows.map((d) => Math.abs(Number(d.value ?? 0))), 1);
          const barAreaH = tall ? 150 : 112;
          return (
            <div>
              <div className="flex items-end gap-1.5 pt-4" style={{ height: barAreaH + 28 }}>
                {rows.map((d, i) => {
                  const v = Number(d.value ?? 0);
                  const hPx = v > 0 ? Math.max(4, Math.round((v / max) * barAreaH)) : 2;
                  return (
                    <div
                      key={`${String(d.label)}-${i}`}
                      className="group flex min-w-0 flex-1 flex-col items-center justify-end"
                      title={`${String(d.label ?? "")}: ${fmtValue(v, spec.format, false)}`}
                    >
                      <span className="mb-1 truncate text-[10px] tabular-nums text-muted-foreground">
                        {v > 0 ? fmtValue(v, spec.format, true) : ""}
                      </span>
                      <div
                        className="w-full max-w-[38px] rounded-t transition-opacity group-hover:opacity-85"
                        style={{
                          height: hPx,
                          background: v > 0 ? CHART_COLORS[i % CHART_COLORS.length] : "hsl(var(--muted))",
                        }}
                      />
                      <span className="mt-1 w-full truncate text-center text-[10px] text-muted-foreground">
                        {String(d.label ?? "")}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })()}
    </div>
  );
}
