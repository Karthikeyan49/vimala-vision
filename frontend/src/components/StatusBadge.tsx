import { statusLabel } from "@/lib/status";
import { cn } from "@/lib/utils";

const GREEN = "bg-emerald-50 text-emerald-700 border-emerald-200";
const AMBER = "bg-amber-50 text-amber-700 border-amber-200";
const RED = "bg-red-50 text-red-600 border-red-200";
const NAVY = "bg-primary/10 text-primary border-primary/25";
const GREY = "bg-muted text-muted-foreground border-border";

/** Green, amber and red are for status only; navy means "on its way"; grey means "over" or "nothing". */
const TONE: Record<string, string> = {
  ...Object.fromEntries(["active", "fixed", "paid", "in_office", "applied", "received", "approved", "purchased", "in_stock", "ok", "present", "installed", "moved", "confirmed", "sent", "recorded", "completed"].map((k) => [k, GREEN])),
  ...Object.fromEntries(["ending", "temporary", "part", "pending", "with_staff", "submitted", "partially_received", "low", "half_day", "requested", "preview", "in_service", "under_repair", "test", "later"].map((k) => [k, AMBER])),
  ...Object.fromEntries(["expired", "inactive", "unpaid", "rejected", "absent", "none", "scrapped", "failed", "urgent"].map((k) => [k, RED])),
  ...Object.fromEntries(["new", "assigned", "accepted", "issue", "collection", "recovery", "office", "recharge", "application", "allotted", "materials", "issued", "on_order", "given", "leave", "permission", "exchanged"].map((k) => [k, NAVY])),
};

/** The one way a status is shown. */
export function StatusBadge({ value, label, className }: { value: string | null | undefined; label?: string; className?: string }) {
  if (!value) return null;
  return (
    <span data-status-badge="" className={cn("inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded border px-2 py-0.5 text-xs font-medium", TONE[value] ?? GREY, className)}>
      <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current" />
      {label ?? statusLabel(value)}
    </span>
  );
}

export default StatusBadge;
