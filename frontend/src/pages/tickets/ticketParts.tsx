import { AlertTriangle, Clock } from "lucide-react";
import type { Column } from "@/components/list/ListShell";
import { StatusBadge } from "@/components/StatusBadge";
import { formatDate, formatDateTime, inr } from "@/lib/format";
import { statusLabel } from "@/lib/status";
import type { TicketRow } from "@/types/vv";

/** 95 → "1 h 35 min"; 3000 → "2 days". */
export function waitText(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  return `${Math.floor(minutes / 1440)} days`;
}

/** "₹350.00, pays on 05-01-2027". */
export const rechargeText = (r: NonNullable<TicketRow["recharge"]>) => `${inr(r.amount)}, pays ${r.pay_on ? `on ${formatDate(r.pay_on)}` : "with next month"}`;

/** The status, with an amber "Temporary fix" and its date beside it while one is waiting. */
export function TicketStatus({ t }: { t: Pick<TicketRow, "kind" | "status" | "temp_fix" | "temp_date" | "temp_late" | "urgent"> }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <StatusBadge value={t.status} label={t.kind === "recovery" && t.status === "fixed" ? "Collected" : undefined} />
      {t.temp_fix && <StatusBadge value="temporary" label={`Temporary fix · ${formatDate(t.temp_date)}`} className={t.temp_late ? "border-red-200 bg-red-50 text-red-600" : undefined} />}
      {t.urgent && !t.temp_fix && !["fixed", "closed", "cancelled"].includes(t.status) && <StatusBadge value="urgent" label="Urgent" />}
    </span>
  );
}

export const ticketColumns: Column<TicketRow>[] = [
  { key: "number", label: "Ticket", sortKey: "number", render: (t) => <><span className="font-medium text-foreground">{t.ticket_number}</span><small className="block text-xs text-muted-foreground">{statusLabel(t.kind)}</small></> },
  { key: "title", label: "Work", render: (t) => <>{t.urgent && <AlertTriangle aria-label="Urgent" className="mr-1 inline h-3.5 w-3.5 text-destructive" />}{t.title}{t.temp_fix && <small className="block text-xs text-muted-foreground">{t.temp_reason}</small>}{t.recharge && <small className="block text-xs text-muted-foreground">{rechargeText(t.recharge)}</small>}</> },
  { key: "customer", label: "Customer", sortKey: "customer", render: (t) => t.customer_name ? <>{t.customer_name}<small className="block text-xs text-muted-foreground">{t.service} {t.user_ref}</small></> : "—" },
  { key: "area", label: "Area", sortKey: "area", minor: true, render: (t) => t.hub_name ?? "—" },
  { key: "staff", label: "Staff", render: (t) => t.staff.length ? t.staff.map((s) => s.name).join(" and ") : t.kind === "recharge" ? "Office" : <span className="text-warning">Nobody yet</span> },
  { key: "created", label: "Raised", sortKey: "created", minor: true, render: (t) => <span title={formatDateTime(t.created_at)}>{formatDate(t.created_at)}</span> },
  { key: "waiting", label: "Waiting time", minor: true, render: (t) => <span className="inline-flex items-center gap-1"><Clock className="h-3.5 w-3.5 text-muted-foreground" />{waitText(t.waiting_minutes)}</span> },
  { key: "status", label: "Status", sortKey: "status", render: (t) => <TicketStatus t={t} /> },
];
