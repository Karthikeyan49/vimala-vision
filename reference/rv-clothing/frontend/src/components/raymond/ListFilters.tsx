/* eslint-disable react-refresh/only-export-components -- the split and the button that shows it belong together */
import { Children, isValidElement, type ReactNode } from "react";
import { SlidersHorizontal } from "lucide-react";
import { ListExport } from "@/components/raymond/ListExport";
import { DateFilter } from "@/components/raymond/DateFilter";
import { flatNodes, isA } from "@/components/erp/flatNodes";
import { Button } from "@/components/ui/button";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { ServerList } from "@/hooks/useServerList";

/**
 * One main dropdown stays outside; the rest go behind the button. A page that still passes everything as `filters`
 * keeps its first one outside (a From and To date count as one), and its plain buttons stay buttons.
 */
export function splitFilters({ mainFilter, moreFilters, filters }: { mainFilter?: ReactNode; moreFilters?: ReactNode; filters?: ReactNode }) {
  const all = flatNodes(filters);
  const isButton = (n: ReactNode) => isA(n, Button, ListExport);
  const old = all.filter((n) => !isButton(n));
  const main = flatNodes(mainFilter, "main");
  if (!main.length && old.length) {
    main.push(old.shift());
    if (isA(main[0], DateFilter)) while (old.length && isA(old[0], DateFilter)) main.push(old.shift());
  }
  return { main, more: [...old, ...flatNodes(moreFilters, "more")], buttons: all.filter(isButton) };
}

const OFF = new Set(["", "all", "undefined", "null", "false", "0"]);
/** What the filters in these nodes are set to now, read from their props: several per node for a date range. */
function valuesOf(nodes: ReactNode): string[] {
  return Children.toArray(nodes).flatMap((n) => {
    if (!isValidElement(n)) return [];
    const p = n.props as Record<string, unknown>;
    const own = ["value", "checked", "from", "to"].filter((k) => k in p).map((k) => String(p[k])).filter((v) => !OFF.has(v));
    return own.length ? own : valuesOf(p.children as ReactNode);
  });
}

/** The "Filters" button: says how many of the filters behind it are on, and can clear just those. */
export function MoreFilters<T>({ list, main, more }: { list: ServerList<T>; main: ReactNode[]; more: ReactNode[] }) {
  if (!more.length) return null;
  // The filters that are on, less the one that is in sight anyway.
  const inSight = valuesOf(main);
  const hidden = (list.activeFilters ?? []).filter((key) => {
    const at = inSight.indexOf(String(list.filters[key]));
    if (at < 0) return true;
    inSight.splice(at, 1);
    return false;
  });
  // A page may keep a filter in its own state instead of the list's: it still counts.
  const known = new Set(Object.values(list.filters ?? {}).map(String));
  const own = more.filter((n) => valuesOf([n]).some((v) => !known.has(v))).length;
  const on = hidden.length + own;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="field" size="sm" data-more-filters="" data-on={on || undefined} aria-label={on ? `Filters, ${on} on` : "Filters"}>
          <SlidersHorizontal className="h-4 w-4" /> Filters
          {on > 0 && <span aria-hidden className="grid h-5 min-w-5 place-items-center rounded-full bg-primary px-1 text-[0.7rem] font-semibold tabular-nums text-primary-foreground">{on}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label="Filters" className="w-80 max-w-[calc(100vw-1.5rem)] p-0">
        <div data-filter-panel="" className="max-h-[min(28rem,65dvh)] space-y-3 overflow-y-auto p-4">{more}</div>
        <div className="flex items-center justify-between gap-2 border-t px-4 py-2.5">
          <Button type="button" variant="ghost" size="sm" disabled={!hidden.length} onClick={() => list.resetFilters(hidden)}>Clear these</Button>
          <PopoverClose asChild><Button type="button" size="sm">Done</Button></PopoverClose>
        </div>
      </PopoverContent>
    </Popover>
  );
}
