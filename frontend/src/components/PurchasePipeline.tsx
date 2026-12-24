import { Check, ClipboardList, Mail, PackageCheck, Send, ShieldCheck, Truck, X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { PurchaseRequestStatus } from "@/types/mptv/common";

/**
 * Where a purchase has got to, as a pipeline rather than a "Next step" column.
 *
 * The list could say which button to press next; it could not say what had
 * already happened, or what was still to come. An approver looking at a
 * five-figure order got one verb and no context.
 *
 * The stages are the real ones — a request is drafted and submitted, the
 * purchasing desk confirms it as a PO (migration 207) and sends it to the
 * vendor, then it is received (possibly over several deliveries) and complete. Receiving is
 * deliberately its own stage rather than a flag on "approved": it is the only
 * stage that can be half done, and half done is the state a store keeper spends
 * most of the week in.
 */
const STAGES: Array<{ key: string; label: string; icon: typeof Check; hint: string }> = [
  { key: "draft",              label: "Draft",     icon: ClipboardList, hint: "Being written" },
  { key: "submitted",          label: "Submitted", icon: Send,          hint: "Waiting for confirmation" },
  { key: "approved",           label: "Confirmed", icon: ShieldCheck,   hint: "Purchase order raised" },
  { key: "sent",               label: "Sent",      icon: Mail,          hint: "Order sent to the vendor" },
  { key: "partially_received", label: "Receiving", icon: Truck,         hint: "Goods arriving" },
  { key: "purchased",          label: "Completed", icon: PackageCheck,  hint: "Everything received" },
];

/**
 * How far along the pipeline a status sits.
 *
 * A rejected purchase stops where it stopped — a request sent back at the
 * confirmation it failed, a cancelled order at the order — rather than
 * pretending the remaining stages are merely pending.
 */
const REACHED: Record<string, number> = {
  draft: 0, submitted: 1, approved: 2, partially_received: 4, purchased: 5, rejected: 1,
};

export function PurchasePipeline({ status, receiptCount = 0, outstandingLines = 0, sent = false, cancelled = false }: {
  status: PurchaseRequestStatus;
  /** The order has gone to the vendor. */
  sent?: boolean;
  /** Rejected AFTER becoming an order — a cancellation, not a send-back. */
  cancelled?: boolean;
  /** Deliveries booked in so far — the Receiving stage's own detail. */
  receiptCount?: number;
  /** Lines still owing goods, so "Receiving" can say how much is left. */
  outstandingLines?: number;
}) {
  const rejected = status === "rejected";
  const reached  = rejected && cancelled ? 2
    : status === "approved" && sent ? 3
    : REACHED[status] ?? 0;
  const failedLabel = cancelled ? "Cancelled" : "Sent back";
  const last     = STAGES.length - 1;

  return (
    <div className="bg-card rounded-xl border shadow-sm p-4 sm:p-6">
      <ol className="flex flex-col sm:flex-row">
        {STAGES.map((stage, i) => {
          const done    = !rejected && i < reached;
          const current = i === reached;
          const failed  = rejected && current;
          const Icon    = failed ? X : done ? Check : stage.icon;

          return (
            <li key={stage.key} className="flex-1 min-w-0">
              {/* The connectors belong to the node, so they can never end up a
                  step out of sync with the circle they run between. */}
              <div className="flex items-center">
                <span className={cn(
                  "hidden sm:block h-0.5 flex-1",
                  i === 0 && "invisible",
                  done || (current && !rejected && i > 0) ? "bg-primary" : failed ? "bg-destructive" : "bg-border",
                )} />
                <span className={cn(
                  "flex h-10 w-10 shrink-0 items-center justify-center rounded-full border-2 transition-colors",
                  failed  && "border-destructive bg-destructive/10 text-destructive",
                  done    && "border-primary bg-primary text-primary-foreground",
                  current && !failed && "border-primary bg-primary/10 text-primary",
                  !done && !current && "border-border bg-muted/40 text-muted-foreground",
                )}>
                  <Icon className="h-5 w-5" />
                </span>
                <span className={cn(
                  "hidden sm:block h-0.5 flex-1",
                  i === last && "invisible",
                  done ? "bg-primary" : "bg-border",
                )} />
                {/* On a phone the row is stacked, so the label sits beside the
                    circle instead of under it. */}
                <div className="sm:hidden ml-3 min-w-0">
                  <p className={cn("text-sm font-medium", done || current ? "text-card-foreground" : "text-muted-foreground")}>
                    {failed ? failedLabel : stage.label}
                  </p>
                </div>
              </div>

              <div className="hidden sm:block mt-2 text-center px-1">
                <p className={cn(
                  "text-sm font-medium truncate",
                  done || current ? "text-card-foreground" : "text-muted-foreground",
                )}>
                  {failed ? failedLabel : stage.label}
                </p>
                <p className="text-xs text-muted-foreground">
                  {failed
                    ? (cancelled ? "This order will not go ahead" : "Back with the requester")
                    : current && stage.key === "partially_received"
                      ? `${receiptCount} receipt${receiptCount === 1 ? "" : "s"} · ${outstandingLines} line${outstandingLines === 1 ? "" : "s"} still owed`
                      : done ? "Done" : stage.hint}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
