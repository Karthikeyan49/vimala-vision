import { Skeleton } from "@/components/ui/skeleton";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { statusClass } from "@/lib/mptv";
import { formatCell, isNumericType, stripBucketPrefix } from "@/lib/reportFormat";
import type { ReportColumn, ReportRow } from "@/types/reporting";

/**
 * The one table that renders every report.
 *
 * It is driven entirely by the `columns` the engine returned — key, label and
 * type — so a new dataset field appears here without a line of frontend change.
 * Writing a table component per report is what let the same figure end up
 * formatted three ways on three screens, which is a large part of what the owner
 * means by the reporting being "generalized" and unhelpful.
 *
 * A grouped report shows its grand total as a footer row. Those totals come from
 * the server, computed over the whole result rather than the page — averaging
 * the averages on screen is the classic way a report footer quietly lies.
 */
export function ReportResultTable({
  columns,
  rows,
  totals,
  loading,
  emptyLabel = "No rows match this report",
  compact = false,
  onRowClick,
}: {
  columns: ReportColumn[];
  rows: ReportRow[];
  /** Grand totals for a grouped report. Rendered as a footer row when present. */
  totals?: ReportRow | null;
  loading?: boolean;
  emptyLabel?: string;
  /** Tighter padding, for a dashboard panel rather than a full report page. */
  compact?: boolean;
  onRowClick?: (row: ReportRow) => void;
}) {
  const pad = compact ? "py-2 px-3" : "py-3 px-4";

  return (
    <ScrollableX>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b bg-muted/50">
            {columns.map((c) => (
              <th
                key={c.key}
                className={cn(
                  pad,
                  "text-xs font-medium uppercase tracking-wider text-muted-foreground whitespace-nowrap",
                  isNumericType(c.type) ? "text-right" : "text-left",
                )}
              >
                {c.label}
              </th>
            ))}
            {/* A column of nothing that takes the slack.
                
                The table is `w-full`, so whatever width the real columns do not
                need is shared out among them — and it goes overwhelmingly to the
                widest text column, which is almost always the first. A four-column
                report drew "Ranipet" and then three hundred pixels of nothing
                before its status, and the eye lost the row on the way across.
                With a filler holding `width:100%`, every real column sizes to its
                own content and the leftover lands here, where there is nothing to
                see. When the columns already overflow it collapses to nothing and
                ScrollableX takes over as before. */}
            <th aria-hidden className="w-full p-0" />
          </tr>
        </thead>
        <tbody>
          {loading &&
            Array.from({ length: 5 }).map((_, i) => (
              <tr key={i} className="border-b">
                {columns.map((c) => (
                  <td key={c.key} className={pad}>
                    <Skeleton className={cn("h-4", isNumericType(c.type) ? "w-16 ml-auto" : "w-32")} />
                  </td>
                ))}
                {columns.length === 0 && (
                  <td className={pad}><Skeleton className="h-4 w-40" /></td>
                )}
                <td aria-hidden className="p-0" />
              </tr>
            ))}

          {!loading && rows.length === 0 && (
            <tr>
              <td
                colSpan={Math.max(1, columns.length) + 1}
                className="px-6 py-8 text-center text-muted-foreground text-sm"
              >
                {emptyLabel}
              </td>
            </tr>
          )}

          {!loading &&
            rows.map((row, i) => (
              <tr
                key={i}
                className={cn(
                  "border-b hover:bg-muted/30 transition-colors",
                  onRowClick && "cursor-pointer",
                )}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
              >
                {columns.map((c) => (
                  <td
                    key={c.key}
                    className={cn(
                      pad,
                      isNumericType(c.type) ? "text-right eco-nums tabular-nums" : "text-left",
                      c.role === "measure" ? "font-medium text-card-foreground" : "text-card-foreground",
                      /* Only free text is allowed to wrap, and only inside a
                         band. Everything else — a figure, a date, a status
                         badge — is short and atomic, and letting the slack
                         column squeeze "28 Aug 2026" onto two lines made the
                         rows tall and the column look broken. A long name still
                         wraps, but between a floor that keeps the column
                         readable and a ceiling that stops one description
                         stretching the table off the page. */
                      c.type === "text" ? "min-w-[9rem] max-w-[24rem]" : "whitespace-nowrap",
                    )}
                  >
                    <Cell column={c} value={row[c.key]} />
                  </td>
                ))}
                <td aria-hidden className="p-0" />
              </tr>
            ))}
        </tbody>

        {!loading && totals && rows.length > 0 && (
          <tfoot>
            <tr className="border-t-2 bg-muted/40">
              {columns.map((c, i) => (
                <td
                  key={c.key}
                  className={cn(
                    pad,
                    "font-semibold text-card-foreground whitespace-nowrap",
                    isNumericType(c.type) ? "text-right eco-nums tabular-nums" : "text-left",
                  )}
                >
                  {c.role === "measure"
                    ? formatCell(totals[c.key], c.type, c.key)
                    : i === 0
                      ? "Total"
                      : ""}
                </td>
              ))}
              <td aria-hidden className="p-0" />
            </tr>
          </tfoot>
        )}
      </table>
    </ScrollableX>
  );
}

/**
 * One cell.
 *
 * Status-shaped values become badges using the app's single status palette, so a
 * ticket status looks the same in a report as it does on the Tickets page. An
 * unknown value falls back to muted rather than inventing a colour — the rule
 * from CLAUDE.md, applied to data the report engine cannot know the shape of.
 */
function Cell({ column, value }: { column: ReportColumn; value: ReportRow[string] }) {
  if (value === null || value === undefined || value === "") {
    return <span className="text-muted-foreground">—</span>;
  }

  if (column.type === "enum") {
    const raw = String(value);
    return (
      <Badge className={cn("border capitalize font-normal", statusClass(raw))}>
        {raw.replace(/_/g, " ")}
      </Badge>
    );
  }

  // Ordering-prefixed buckets ('2 1-3 days') are shown with the prefix stripped
  // and NOT coloured. Colouring them by the digit was the obvious idea and it is
  // wrong: the digit encodes sort order, and the direction of that order differs
  // per column — '0 Overdue' is the worst maintenance state while '0 Under 3
  // months' is simply the newest tenure band, and '5 Closed' is the best ticket
  // age. A badge whose colour means the opposite thing on the next report is
  // worse than no badge, so these read as plain text until the catalogue is
  // taught to declare a direction.
  if (column.type === "text" && /^[0-9] \S/.test(String(value))) {
    return <>{stripBucketPrefix(String(value))}</>;
  }

  if (column.type === "bool") {
    return (
      <Badge className={cn("border font-normal", value ? statusClass("active") : statusClass("inactive"))}>
        {value ? "Yes" : "No"}
      </Badge>
    );
  }

  return <>{formatCell(value, column.type, column.key)}</>;
}
