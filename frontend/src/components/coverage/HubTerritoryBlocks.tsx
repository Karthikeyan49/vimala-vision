import { useMemo, useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { hubColour } from "./hubPalette";
import type { HubAreaCoverage, HubMapEntry } from "@/types/mptv/hubs";

/**
 * Coverage as territory blocks — every hub, every area it covers, on one page.
 *
 * Deliberately NOT geographic. The client asks "who covers Mosur?", and that
 * question is answered by a name, not by a coordinate — which matters here
 * because only 195 of 555 operators have been geocoded but all 555 have an
 * area. A real map can only draw a third of the network; this draws all of it.
 *
 * Each area is a chip weighted by how many operators sit in it, so the shape of
 * a hub's workload is visible at a glance: one dense town plus a long tail of
 * villages looks different from thirty evenly-spread hamlets, and those two
 * hubs need staffing differently.
 */

/** Chips shown before a hub collapses to "+N more". Roughly two rows. */
const CHIP_LIMIT = 12;

export function HubTerritoryBlocks({
  hubs, areas, loading,
}: {
  hubs: HubMapEntry[];
  areas: HubAreaCoverage[];
  loading: boolean;
}) {
  const [search, setSearch]     = useState("");
  const [expanded, setExpanded] = useState<Set<number>>(new Set());

  const byHub = useMemo(() => {
    const m = new Map<number, HubAreaCoverage[]>();
    for (const a of areas) {
      if (!m.has(a.hub_id)) m.set(a.hub_id, []);
      m.get(a.hub_id)!.push(a);
    }
    // Busiest area first — that is the one somebody is looking for.
    for (const list of m.values()) {
      list.sort((x, y) =>
        (y.operator_count - x.operator_count) || x.area.localeCompare(y.area));
    }
    return m;
  }, [areas]);

  /** Hubs in descending size, each with its areas and totals. */
  const blocks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return hubs
      .map((h, i) => {
        const list = byHub.get(h.id) ?? [];
        return {
          hub: h,
          colour: hubColour(i),
          areas: list,
          operators: list.reduce((s, a) => s + a.operator_count, 0),
          customers: list.reduce((s, a) => s + a.customer_count, 0),
        };
      })
      .filter((b) => {
        if (!q) return true;
        // Searching an AREA must surface the hub that covers it — that is the
        // whole point of the view, so the match runs over the areas too.
        return b.hub.name.toLowerCase().includes(q)
          || (b.hub.taluk ?? "").toLowerCase().includes(q)
          || b.areas.some((a) => a.area.toLowerCase().includes(q));
      })
      .sort((a, b) => b.operators - a.operators);
  }, [hubs, byHub, search]);

  const q = search.trim().toLowerCase();

  if (loading) {
    return (
      <div className="p-4 grid grid-cols-1 lg:grid-cols-2 gap-4">
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-44 w-full" />)}
      </div>
    );
  }

  return (
    <div className="p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {blocks.length} hub{blocks.length === 1 ? "" : "s"} ·{" "}
          {blocks.reduce((s, b) => s + b.areas.length, 0)} areas ·{" "}
          {blocks.reduce((s, b) => s + b.operators, 0)} operators
        </p>
        <div className="relative w-72">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            className="pl-9"
            placeholder="Find an area, hub or taluk…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {blocks.length === 0 && (
        <p className="py-16 text-center text-sm text-muted-foreground">
          Nothing covers &ldquo;{search}&rdquo;.
        </p>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 gap-4">
        {blocks.map((b) => {
          const open   = expanded.has(b.hub.id) || !!q;
          const shown  = open ? b.areas : b.areas.slice(0, CHIP_LIMIT);
          const hidden = b.areas.length - shown.length;
          const top    = b.areas[0]?.operator_count ?? 1;

          return (
            <section
              key={b.hub.id}
              className="rounded-xl border overflow-hidden"
              style={{ backgroundColor: b.colour.wash, borderColor: b.colour.fill }}
            >
              <header
                className="px-4 py-2.5 flex items-baseline justify-between gap-3 border-b"
                style={{ borderColor: b.colour.fill }}
              >
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold truncate" style={{ color: b.colour.stroke }}>
                    {b.hub.name}
                  </h3>
                  {b.hub.taluk && (
                    <p className="text-xs text-muted-foreground truncate">{b.hub.taluk} taluk</p>
                  )}
                </div>
                <p className="text-xs text-muted-foreground whitespace-nowrap tabular-nums">
                  {b.operators} op{b.operators === 1 ? "" : "s"} · {b.areas.length} area{b.areas.length === 1 ? "" : "s"}
                </p>
              </header>

              <div className="p-3 flex flex-wrap gap-1.5">
                {shown.length === 0 && (
                  <p className="text-xs text-muted-foreground py-2">
                    No areas recorded against this hub yet.
                  </p>
                )}
                {shown.map((a) => {
                  // Weight, not a bar chart: enough to make the dense areas
                  // stand out without turning the block into a graph.
                  const share = a.operator_count / top;
                  const hit   = q && a.area.toLowerCase().includes(q);
                  return (
                    <span
                      key={a.area}
                      title={`${a.area} — ${a.operator_count} operator${a.operator_count === 1 ? "" : "s"}`
                             + (a.customer_count ? `, ${a.customer_count} customer${a.customer_count === 1 ? "" : "s"}` : "")}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs",
                        hit && "ring-2 ring-offset-1 ring-offset-background",
                      )}
                      style={{
                        backgroundColor: b.colour.at(0.06 + share * 0.20),
                        borderColor: b.colour.fill,
                        color: share > 0.55 ? b.colour.stroke : undefined,
                        fontWeight: share > 0.55 ? 600 : 400,
                        // @ts-expect-error -- CSS custom property for the ring colour
                        "--tw-ring-color": b.colour.stroke,
                      }}
                    >
                      <span className="truncate max-w-[12rem]">{a.area}</span>
                      <span className="tabular-nums text-muted-foreground">{a.operator_count}</span>
                    </span>
                  );
                })}

                {hidden > 0 && (
                  <button
                    type="button"
                    onClick={() => setExpanded((prev) => {
                      const next = new Set(prev);
                      next.add(b.hub.id);
                      return next;
                    })}
                    className="inline-flex items-center gap-1 rounded-md border border-dashed px-2 py-1 text-xs text-muted-foreground hover:bg-background/60"
                  >
                    <ChevronDown className="h-3 w-3" /> {hidden} more
                  </button>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

export default HubTerritoryBlocks;
