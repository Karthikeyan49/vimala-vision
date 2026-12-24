import { ArrowDown, ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/raymond/Field";
import type { SortDir } from "@/types/common";
import { sortDirLabel, sortKindOf, type SortKind, type SortableColumn } from "./listSortHelpers";

const firstDir = (kind: SortKind): SortDir => (kind === "text" ? "asc" : "desc");

/**
 * The visible "Sort" control of a list: which column, and one button that says the order in words —
 * "Newest first" / "Oldest first" for a date. The column headings still sort when clicked; this makes the
 * feature findable (the heading arrows alone were missed).
 */
export function ListSortControl({ columns, sort, dir, onSort }: {
  columns: SortableColumn[];
  sort: string;
  dir: SortDir;
  onSort: (key: string, dir: SortDir) => void;
}) {
  const sortable = columns.filter((c) => c.sortKey);
  if (!sortable.length) return null;
  const active = sortable.find((c) => c.sortKey === sort);
  const kind = sortKindOf(active, sort);
  const flip: SortDir = dir === "desc" ? "asc" : "desc";
  return (
    <div data-list-sort="" className="flex shrink-0 items-center gap-1.5">
      <span className="text-xs text-muted-foreground max-xl:sr-only">Sort</span>
      {sortable.length > 1 && (
        <NativeSelect
          aria-label="Sort by"
          className="w-40"
          value={active?.sortKey ?? ""}
          placeholder="Choose a column"
          options={sortable.map((c) => ({ value: c.sortKey!, label: c.label }))}
          onChange={(key) => {
            if (!key) return;
            const col = sortable.find((c) => c.sortKey === key);
            onSort(key, firstDir(sortKindOf(col, key)));
          }}
        />
      )}
      {active ? (
        <Button
          type="button"
          variant="field"
          size="sm"
          className="whitespace-nowrap"
          aria-label={`Order: ${sortDirLabel(kind, dir)}. Change to ${sortDirLabel(kind, flip)}`}
          title={`Change to ${sortDirLabel(kind, flip)}`}
          onClick={() => onSort(active.sortKey!, flip)}
        >
          {dir === "desc" ? <ArrowDown className="h-3.5 w-3.5" /> : <ArrowUp className="h-3.5 w-3.5" />}
          {sortable.length === 1 ? `${active.label}: ` : ""}{sortDirLabel(kind, dir)}
        </Button>
      ) : sortable.length === 1 ? (
        // Nothing is sorted yet (a report in the server's own order): one click starts the order.
        <Button
          type="button"
          variant="field"
          size="sm"
          className="whitespace-nowrap"
          aria-label={`Sort by ${sortable[0].label}`}
          onClick={() => onSort(sortable[0].sortKey!, firstDir(sortKindOf(sortable[0], sortable[0].sortKey!)))}
        >
          By {sortable[0].label}
        </Button>
      ) : null}
    </div>
  );
}

export default ListSortControl;
