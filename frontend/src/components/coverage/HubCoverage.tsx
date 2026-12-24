import { useState } from "react";
import { LayoutGrid, GitBranch, MapPin } from "lucide-react";
import { cn } from "@/lib/utils";
import { HubTerritoryBlocks } from "./HubTerritoryBlocks";
import { HubBranchDiagram } from "./HubBranchDiagram";
import { HubGeoMap } from "./HubGeoMap";
import type { CoveragePoint, HubAreaCoverage, HubMapEntry } from "@/types/mptv/hubs";

/**
 * Hub coverage — two drawings of the same question, so the client can pick.
 *
 * The two schematic drawings work off AREA NAMES, so they cover all 555
 * operators. The map covers only the 22 hubs that have coordinates — fewer
 * records, but the only view that shows where things actually are relative to
 * each other. They answer different questions and both are kept.
 *
 * The map is `HubGeoMap`, rebuilt from measurements of this data. The earlier
 * `HubMap.tsx` is superseded and no longer imported.
 *
 * The choice is remembered per browser. Once the client says which one they
 * want, the other comes out — this switcher is scaffolding for that decision.
 */

type View = "blocks" | "branch" | "map";

const STORE_KEY = "mptv.hubCoverageView";

const VIEWS: Array<{ id: View; label: string; icon: typeof LayoutGrid; blurb: string }> = [
  { id: "blocks", label: "Territory blocks", icon: LayoutGrid,
    blurb: "Every hub and every area it covers, on one page." },
  { id: "branch", label: "Branch diagram",   icon: GitBranch,
    blurb: "One hub drawn as its areas branching off it, weighted by operators." },
  { id: "map",    label: "Map",              icon: MapPin,
    blurb: "The 22 hubs that have coordinates, placed accurately. Click one for its operators." },
];

export function HubCoverage({
  hubs, areas, operators, loading,
}: {
  hubs: HubMapEntry[];
  areas: HubAreaCoverage[];
  operators: CoveragePoint[];
  loading: boolean;
}) {
  const [view, setView] = useState<View>(() => {
    // localStorage throws in some embedded/preview contexts; a remembered tab
    // is not worth a blank page.
    try {
      const v = localStorage.getItem(STORE_KEY);
      // "territory" is deliberately not accepted: anyone who picked the old map
      // view falls back to blocks rather than to a mode that no longer exists.
      if (v === "blocks" || v === "branch" || v === "map") return v;
    } catch { /* ignore */ }
    return "blocks";
  });

  const choose = (v: View) => {
    setView(v);
    try { localStorage.setItem(STORE_KEY, v); } catch { /* ignore */ }
  };

  const active = VIEWS.find((v) => v.id === view) ?? VIEWS[0];

  return (
    <div>
      <div className="px-4 pt-4 flex flex-wrap items-center gap-2">
        {VIEWS.map((v) => {
          const Icon = v.icon;
          const on = v.id === view;
          return (
            <button
              key={v.id}
              type="button"
              onClick={() => choose(v.id)}
              aria-pressed={on}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm transition-colors",
                on
                  ? "border-primary/40 bg-primary/5 text-foreground font-medium"
                  : "text-muted-foreground hover:bg-muted/40",
              )}
            >
              <Icon className="h-4 w-4" />
              {v.label}
            </button>
          );
        })}
        <p className="text-xs text-muted-foreground ml-1">{active.blurb}</p>
      </div>

      {view === "blocks" && (
        <HubTerritoryBlocks hubs={hubs} areas={areas} loading={loading} />
      )}

      {view === "branch" && (
        <HubBranchDiagram hubs={hubs} areas={areas} loading={loading} />
      )}

      {view === "map" && (
        <HubGeoMap hubs={hubs} operators={operators} loading={loading} />
      )}

    </div>
  );
}

export default HubCoverage;
