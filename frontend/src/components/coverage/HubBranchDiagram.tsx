import { useEffect, useMemo, useRef, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { cn } from "@/lib/utils";
import { hubColour } from "./hubPalette";
import type { HubAreaCoverage, HubMapEntry } from "@/types/mptv/hubs";
import { ScrollableX } from "@/components/ui/scrollable-x";

/**
 * One hub, drawn as its covered areas branching off it.
 *
 * A TWO-SIDED FAN, not a radial burst. A radial layout is the obvious choice
 * and the wrong one here: the labels are Tamil place names of very uneven
 * length — SAMPATHRAYANPETAI next to ATHUR — and radiating them at arbitrary
 * angles means rotated text, collisions at the top and bottom, and no
 * alignment to read down. Splitting them left and right and stacking each side
 * vertically keeps every label horizontal, left- or right-aligned, and legible
 * at 32 areas, which is the worst case in this data.
 *
 * Branch thickness carries operator count. The eye picks up "this hub is really
 * one big town plus twenty hamlets" from the shape before reading any number.
 */

const ROW_H      = 22;   // vertical pitch between branches
const HUB_W      = 148;  // hub box width
const HUB_H      = 62;
const GAP        = 92;   // horizontal run from hub box to a label
const PAD_Y      = 24;
const LABEL_PAD  = 10;

export function HubBranchDiagram({
  hubs, areas, loading,
}: {
  hubs: HubMapEntry[];
  areas: HubAreaCoverage[];
  loading: boolean;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  const [hubId, setHubId] = useState<number | null>(null);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(560, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /** Hubs with their areas, biggest first — the default pick is the busiest. */
  const ranked = useMemo(() => {
    const by = new Map<number, HubAreaCoverage[]>();
    for (const a of areas) {
      if (!by.has(a.hub_id)) by.set(a.hub_id, []);
      by.get(a.hub_id)!.push(a);
    }
    return hubs
      .map((h, i) => {
        const list = (by.get(h.id) ?? [])
          .slice()
          .sort((x, y) => (y.operator_count - x.operator_count) || x.area.localeCompare(y.area));
        return {
          hub: h,
          colour: hubColour(i),
          areas: list,
          operators: list.reduce((s, a) => s + a.operator_count, 0),
        };
      })
      .sort((a, b) => b.operators - a.operators);
  }, [hubs, areas]);

  useEffect(() => {
    if (hubId === null && ranked.length) setHubId(ranked[0].hub.id);
  }, [ranked, hubId]);

  const current = ranked.find((r) => r.hub.id === hubId) ?? ranked[0];

  if (loading) return <div className="p-4"><Skeleton className="h-[520px] w-full" /></div>;
  if (!current) return <div className="px-6 py-16 text-center text-sm text-muted-foreground">No hubs to draw</div>;

  // Split the areas down the middle, biggest alternating so neither side is
  // all the heavy branches.
  const left: typeof current.areas  = [];
  const right: typeof current.areas = [];
  current.areas.forEach((a, i) => (i % 2 === 0 ? right : left).push(a));

  const rows   = Math.max(left.length, right.length, 1);
  const height = Math.max(HUB_H + PAD_Y * 2, rows * ROW_H + PAD_Y * 2);
  const cx     = width / 2;
  const cy     = height / 2;
  const top    = current.areas[0]?.operator_count ?? 1;

  /** Where a branch on one side sits vertically, centred as a group. */
  const yFor = (i: number, count: number) =>
    cy - ((count - 1) * ROW_H) / 2 + i * ROW_H;

  const branch = (a: HubAreaCoverage, i: number, side: "left" | "right", count: number) => {
    const y    = yFor(i, count);
    const dir  = side === "left" ? -1 : 1;
    const x0   = cx + dir * (HUB_W / 2);
    const x1   = cx + dir * (HUB_W / 2 + GAP);
    const w    = 1 + (a.operator_count / top) * 5;
    // A cubic with horizontal control points leaves the hub and meets the label
    // flat, so branches read as lines rather than as a spray of diagonals.
    const d    = `M ${x0} ${cy} C ${x0 + dir * GAP * 0.55} ${cy}, ${x1 - dir * GAP * 0.45} ${y}, ${x1} ${y}`;

    return (
      <g key={`${side}-${a.area}`}>
        <path d={d} fill="none" stroke={current.colour.stroke} strokeWidth={w} strokeOpacity={0.55} />
        <circle cx={x1} cy={y} r={2.5 + (a.operator_count / top) * 2} fill={current.colour.stroke} />
        <text
          x={x1 + dir * LABEL_PAD}
          y={y}
          textAnchor={side === "left" ? "end" : "start"}
          dominantBaseline="central"
          className="text-[11px] fill-foreground"
          style={{ fontWeight: a.operator_count / top > 0.55 ? 600 : 400 }}
        >
          {a.area}
          <tspan className="fill-muted-foreground"> · {a.operator_count}</tspan>
        </text>
      </g>
    );
  };

  return (
    <div className="p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground">Hub</span>
          <Select value={String(current.hub.id)} onValueChange={(v) => setHubId(Number(v))}>
            <SelectTrigger className="w-72"><SelectValue /></SelectTrigger>
            <SelectContent className="max-h-80">
              {ranked.map((r) => (
                <SelectItem key={r.hub.id} value={String(r.hub.id)}>
                  {r.hub.name} · {r.operators} ops · {r.areas.length} areas
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <p className="text-sm text-muted-foreground">
          {current.hub.taluk && <>{current.hub.taluk} taluk · </>}
          {current.areas.length} areas · {current.operators} operators
          {current.hub.radius_km ? <> · {current.hub.radius_km} km stated radius</> : null}
        </p>
      </div>

      {/* boxRef measures the BOX, not the scroller: ScrollableX owns the
          overflow, and observing that would feed the SVG its own width. */}
      <div ref={boxRef} className="rounded-lg border bg-muted/10">
        <ScrollableX>
        <svg width={width} height={height} className="block">
          {left.map((a, i) => branch(a, i, "left", left.length))}
          {right.map((a, i) => branch(a, i, "right", right.length))}

          <rect
            x={cx - HUB_W / 2} y={cy - HUB_H / 2}
            width={HUB_W} height={HUB_H} rx={10}
            fill={current.colour.at(0.16)}
            stroke={current.colour.stroke}
            strokeWidth={1.5}
          />
          <text x={cx} y={cy - 10} textAnchor="middle" className="text-[13px] font-semibold"
                fill={current.colour.stroke}>
            {current.hub.name}
          </text>
          <text x={cx} y={cy + 8} textAnchor="middle" className="text-[10px] fill-muted-foreground">
            {current.operators} operators
          </text>
          <text x={cx} y={cy + 22} textAnchor="middle" className="text-[10px] fill-muted-foreground">
            {current.hub.technician_count} technician{current.hub.technician_count === 1 ? "" : "s"}
          </text>
        </svg>
        </ScrollableX>
      </div>

      <p className="text-xs text-muted-foreground">
        Branch thickness is the number of operators in that area. Areas come from
        the operator records, so every operator is represented &mdash; not only
        the ones with map coordinates.
      </p>

      {current.areas.length === 0 && (
        <p className={cn("text-sm text-muted-foreground")}>
          No areas are recorded against this hub yet.
        </p>
      )}
    </div>
  );
}

export default HubBranchDiagram;
