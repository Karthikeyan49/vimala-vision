import { isValidElement, type ReactNode } from "react";
import { RowActionsMenu } from "@/components/RowActionsMenu";
import { Skeleton } from "@/components/ui/skeleton";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { cn } from "@/lib/utils";
import type { Column } from "./ListShell";

const STATUS_LABELS = ["Status", "State", "Active", "Stage"];

/**
 * Which column goes where on a card. The first named column is the title and the status stands beside it. A column with
 * no heading is a control: a tick box when it comes before the title, buttons at the foot when it comes after.
 */
function cardParts<T>(columns: Column<T>[]) {
  const isControl = (c: Column<T>) => c.label === "" || c.label === "Actions";
  const title = columns.find((c) => !isControl(c));
  const at = title ? columns.indexOf(title) : columns.length;
  const status = STATUS_LABELS.map((l) => columns.find((c) => c !== title && c.label === l)).find(Boolean);
  return {
    title,
    status,
    lead: columns.slice(0, at),
    facts: columns.filter((c) => c !== title && c !== status && !isControl(c)),
    foot: columns.slice(at + 1).filter(isControl),
  };
}

/** Nothing to say: empty, a dash, or a plain tag around one of those. Such facts are left off the card. */
function isBlank(v: ReactNode): boolean {
  if (isValidElement<{ children?: ReactNode }>(v)) return typeof v.type === "string" && v.props.children !== undefined && isBlank(v.props.children);
  return v === null || v === undefined || typeof v === "boolean" || v === "" || v === "—" || v === "-";
}

/** A list on a phone: one card per row in place of the table. Used by ListShell, and by Material Planning for its two plan tables. */
export function ListCards<T extends { id?: number | string }>({ rows, columns, showMinor, initialLoading, loading, empty, open, rowActions, rowLabel, rowClassName }: {
  rows: T[];
  columns: Column<T>[];
  /** Also show the columns marked `minor`. */
  showMinor: boolean;
  initialLoading: boolean;
  loading: boolean;
  empty: string;
  /** What tapping the card does; null when the row opens nothing. */
  open: (row: T) => (() => void) | null;
  rowActions?: (row: T) => ReactNode;
  rowLabel?: (row: T) => string;
  rowClassName?: (row: T) => string | undefined;
}) {
  if (initialLoading) {
    return (
      <ul data-list-cards="" aria-busy="true">
        {Array.from({ length: 5 }, (_, i) => (
          <li key={i} className="space-y-2 border-b px-4 py-3">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
          </li>
        ))}
      </ul>
    );
  }
  if (!rows.length) return <p className="px-6 py-8 text-center text-sm text-muted-foreground">{empty}</p>;

  const { title, status, lead, facts, foot } = cardParts(columns);
  const shown = showMinor ? facts : facts.filter((c) => !c.minor);
  return (
    <ul data-list-cards="">
      {rows.map((row, i) => {
        const go = open(row);
        const actions = rowActions?.(row);
        const pairs = shown.map((c) => ({ key: c.key, label: c.label, value: c.render(row) })).filter((x) => !isBlank(x.value));
        const buttons = foot.map((c) => ({ key: c.key, value: c.render(row) })).filter((x) => !isBlank(x.value));
        return (
          <li
            key={String(row.id ?? i)}
            className={cn("border-b px-4 py-3 text-sm last:border-b-0 text-card-foreground transition-colors", go && ROW_OPEN_CLASS, rowClassName?.(row), loading && "opacity-70")}
            {...(go ? rowOpenProps(go) : {})}
          >
            <div className="flex items-start gap-2">
              {lead.map((c) => <div key={c.key} className="shrink-0 empty:hidden">{c.render(row)}</div>)}
              <div className="min-w-0 flex-1 break-words font-semibold [&_small]:font-normal [&_strong]:!max-w-none [&_strong]:!whitespace-normal">{title?.render(row)}</div>
              {status && <div className="max-w-[50%] shrink-0 text-right">{status.render(row)}</div>}
              {actions && <div className="-my-1 shrink-0"><RowActionsMenu ariaLabel={`Actions for ${rowLabel?.(row) ?? "this row"}`}>{actions}</RowActionsMenu></div>}
            </div>
            {pairs.length > 0 && (
              <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2">
                {pairs.map((x) => (
                  <div key={x.key} className="min-w-0">
                    <dt className="text-xs text-muted-foreground">{x.label}</dt>
                    <dd className="break-words [&_strong]:!max-w-full [&_strong]:!whitespace-normal">{x.value}</dd>
                  </div>
                ))}
              </dl>
            )}
            {buttons.length > 0 && <div className="mt-2 flex flex-wrap items-center gap-2 empty:hidden">{buttons.map((x) => <div key={x.key} className="empty:hidden">{x.value}</div>)}</div>}
          </li>
        );
      })}
    </ul>
  );
}
