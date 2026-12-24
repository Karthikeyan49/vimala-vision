import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { PaginationBar } from "@/components/PaginationBar";
import { useCardPagedRows } from "@/hooks/usePagedRows";
import { ticketApi } from "@/lib/api/mptv/tickets";
import { formatDate, humanise, LINE_TYPE_LABELS, statusClass } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import { CARD_PAGE_SIZES } from "@/types/mptv/common";
import type { Ticket } from "@/types/mptv/tickets";

/**
 * Rows per page.
 *
 * This used to be MAX_ROWS = 20, a hard cap: the twenty newest were listed and
 * everything older was described in a sentence pointing at the Tickets page.
 * For a connection that has been trouble for years that hid most of its own
 * history behind a link. The rows are all fetched anyway — the cause badges and
 * the resolved/open counts above are computed from the whole set — so paging
 * them costs nothing and the older ones are now two clicks away instead of a
 * different page with a filter to re-apply.
 */

const RESOLVED = ["resolved", "closed"];

interface Props {
  /** Exactly one of these. The other filter is simply not sent. */
  operatorId?: number;
  customerId?: number;
}

/**
 * Every complaint ever raised for one operator or one customer, with what broke
 * and what was done about it.
 *
 * This replaced "Hub coverage" on the operator page. That panel answered a
 * question nobody had open the record to ask, and was blank until you pressed a
 * button; the question people actually arrive with is "has this one been
 * trouble before, and what was it last time".
 *
 * Counts are computed here rather than asked of the server. The rows have to be
 * fetched to be listed anyway, so a separate aggregate endpoint would be a
 * second round trip to re-derive what is already in hand.
 */
export function IssueHistoryPanel({ operatorId, customerId }: Props) {
  const navigate = useNavigate();
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const key = operatorId ?? customerId;
    if (!key) { setLoading(false); return; }

    let dead = false;
    setLoading(true);
    ticketApi
      .list({
        ...(operatorId ? { operator_id: String(operatorId) } : {}),
        ...(customerId ? { customer_id: String(customerId) } : {}),
        per_page: "all",
        sort: "created",
        dir: "desc",
      })
      .then((res) => { if (!dead) setTickets(res.data ?? []); })
      .catch(() => { if (!dead) setTickets([]); })
      .finally(() => { if (!dead) setLoading(false); });

    return () => { dead = true; };
  }, [operatorId, customerId]);

  const resolved = tickets.filter((t) => RESOLVED.includes(String(t.status))).length;
  const open = tickets.length - resolved;

  // Grouped by what broke. Anything finished without a cause recorded is shown
  // as such rather than dropped — a blank cause is itself worth seeing.
  const byCause = new Map<string, number>();
  for (const t of tickets) {
    const cause = t.defect_category?.trim() || "Not recorded";
    byCause.set(cause, (byCause.get(cause) ?? 0) + 1);
  }
  const causes = [...byCause.entries()].sort((a, b) => b[1] - a[1]);

  // Five rows by default — this is a panel beside other panels, not a full
  // table — with 10 and 25 on offer. The picker is safe here because card
  // paging keeps its own remembered size: it no longer writes the preference
  // the record lists elsewhere read, which is why there was none before.
  const paging = useCardPagedRows(tickets);

  return (
    <div className="bg-card rounded-xl border shadow-sm">
      <div className="p-4 border-b">
        <h2 className="text-base font-semibold text-card-foreground">Issue history</h2>
        <p className="text-xs text-muted-foreground mt-1">
          {loading
            ? "Loading every complaint raised against this connection…"
            : tickets.length === 0
              ? "No complaint has ever been raised here."
              : `${tickets.length} ${tickets.length === 1 ? "issue" : "issues"} raised · ${resolved} resolved · ${open} still open`}
        </p>
      </div>

      {loading ? (
        <div className="p-4 space-y-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </div>
      ) : tickets.length === 0 ? (
        <div className="p-4">
          <p className="text-sm text-muted-foreground py-6 text-center">
            Nothing has gone wrong here yet.
          </p>
        </div>
      ) : (
        <>
          <div className="px-4 pt-4 flex flex-wrap gap-2">
            {causes.map(([cause, count]) => (
              <Badge key={cause} variant="outline" className="border font-normal">
                <span className="capitalize">{cause}</span>
                <span className="ml-1.5 text-muted-foreground">{count}</span>
              </Badge>
            ))}
          </div>

          <div className="p-4 space-y-2">
            {paging.rows.map((t) => {
              const isResolved = RESOLVED.includes(String(t.status));
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => navigate(`/tickets/${t.id}`)}
                  className="w-full text-left rounded-lg border p-3 transition-colors hover:bg-muted/30"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium text-card-foreground">{t.title}</span>
                    <Badge className={cn("border capitalize shrink-0", statusClass(t.status))}>
                      {humanise(t.status)}
                    </Badge>
                  </div>

                  <p className="text-xs text-muted-foreground mt-1">
                    {t.ticket_number} · raised {formatDate(t.created_at)}
                    {t.line_category && <> · {LINE_TYPE_LABELS[t.line_category] ?? humanise(t.line_category)}</>}
                    {t.defect_category && <> · <span className="capitalize">{t.defect_category}</span></>}
                  </p>

                  {/* How it was put right. An unresolved ticket says so instead
                      of leaving the row looking like it simply lacks notes. */}
                  <p className="text-xs mt-1.5 flex items-start gap-1.5">
                    {isResolved ? (
                      <span className="text-muted-foreground">
                        Resolved {formatDate(t.resolved_at)}
                        {t.employee_name ? ` by ${t.employee_name}` : ""}
                        {t.resolution_notes ? ` — ${t.resolution_notes}` : ""}
                      </span>
                    ) : (
                      <>
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600 mt-px" />
                        <span className="text-muted-foreground">
                          Not resolved yet
                          {t.employee_name ? ` · with ${t.employee_name}` : " · unassigned"}
                        </span>
                      </>
                    )}
                  </p>
                </button>
              );
            })}

            {paging.total > CARD_PAGE_SIZES[0] && (
              <PaginationBar
                page={paging.page}
                totalPages={paging.totalPages}
                total={paging.total}
                onPage={paging.setPage}
                perPage={paging.size}
                onPerPage={paging.setSize}
                sizes={CARD_PAGE_SIZES}
                itemLabel="issues"
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}

export default IssueHistoryPanel;
