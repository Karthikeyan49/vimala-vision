import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, MapPin, Plus } from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { RecordPicker } from "@/components/erp/Pickers";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/contexts/AuthContext";
import { useAutoRefresh } from "@/hooks/useAutoRefresh";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { formatDate } from "@/lib/format";
import { useService } from "@/lib/service";
import type { TicketRow, TicketStatus } from "@/types/vv";
import { AssignDialog } from "./TicketDetail";
import { rechargeText, waitText } from "./ticketParts";

const COLUMNS: { status: TicketStatus; title: string; empty: string }[] = [
  { status: "new", title: "New", empty: "Every ticket has someone" }, { status: "assigned", title: "Assigned", empty: "Nobody is waiting to accept" }, { status: "accepted", title: "Accepted", empty: "No work going on" }, { status: "fixed", title: "Fixed, to close", empty: "Nothing to close" },
];

/** Today's work at a glance: every open ticket by its step, oldest first. */
export default function WorkBoard() {
  const { canEdit } = useAuth();
  const service = useService();
  const [staff, setStaff] = useState("");
  const [rows, setRows] = useState<Partial<Record<TicketStatus, TicketRow[]>> | null>(null);
  const [error, setError] = useState("");
  const [assign, setAssign] = useState<TicketRow | null>(null);
  const load = () => Promise.all(COLUMNS.map((c) => api.get<TicketRow[]>("/admin/tickets", { status: c.status, service, employee_id: staff, per_page: 50, sort: "created", dir: "asc" })))
    .then((all) => { setRows(Object.fromEntries(COLUMNS.map((c, i) => [c.status, [...all[i].data].sort((a, b) => Number(b.urgent) - Number(a.urgent))]))); setError(""); }).catch((e) => setError(errorMessage(e)));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [service, staff]);
  useAutoRefresh(() => { void load(); });
  return (
    <Screen code="TK-02" title="Work board" description="Every open ticket by its step. Urgent ones and temporary fixes are on top, then the oldest."
      actions={canEdit("tickets") && <Button asChild><Link to="/tickets/new"><Plus className="h-4 w-4" /> New ticket</Link></Button>}>
      <div className="max-w-xs"><RecordPicker kind="staff" value={staff} clearLabel="All staff" aria-label="Staff" onChange={(o) => setStaff(o?.value ?? "")} /></div>
      {error && <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {COLUMNS.map((c) => (
          <section key={c.status} aria-label={c.title} className="min-w-0 rounded-xl border bg-card shadow-sm">
            <h2 className="flex items-center justify-between border-b px-4 py-3 text-sm font-semibold">{c.title}<span className="rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums">{rows?.[c.status]?.length ?? "–"}</span></h2>
            <div className="space-y-2 p-3">
              {!rows ? <Skeleton className="h-24 w-full" /> : !rows[c.status]?.length ? <p className="py-6 text-center text-sm text-muted-foreground">{c.empty}</p> : rows[c.status]!.map((t) => (
                <article key={t.id} className="rounded-lg border bg-card p-3 text-sm">
                  <Link to={`/tickets/${t.id}`} className="block space-y-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <span className="flex items-center justify-between gap-2"><span className="font-semibold text-primary">{t.ticket_number}</span><span className="text-xs text-muted-foreground">{waitText(t.waiting_minutes)}</span></span>
                    <span className="block font-medium">{t.urgent && <AlertTriangle aria-label="Urgent" className="mr-1 inline h-3.5 w-3.5 text-destructive" />}{t.title}</span>
                    {t.customer_name && <span className="block text-muted-foreground">{t.customer_name}</span>}
                    {t.hub_name && <span className="flex items-center gap-1 text-xs text-muted-foreground"><MapPin className="h-3 w-3" />{t.hub_name}</span>}
                    {t.recharge && <span className="block text-xs text-muted-foreground">{rechargeText(t.recharge)}</span>}
                    {t.temp_fix && <StatusBadge value="temporary" label={`Finish on ${formatDate(t.temp_date)}`} />}
                  </Link>
                  <div className="mt-2 flex items-center justify-between gap-2 border-t pt-2 text-xs"><span className="min-w-0 truncate">{t.staff.map((s) => s.name).join(", ") || (t.kind === "recharge" ? "Office, in the portal" : "Nobody yet")}</span>
                    {canEdit("tickets") && c.status !== "fixed" && t.kind !== "recharge" && <button type="button" onClick={() => setAssign(t)} className="shrink-0 cursor-pointer font-medium text-primary hover:underline">{t.staff.length ? "Change" : "Give to staff"}</button>}</div>
                </article>
              ))}
            </div>
          </section>
        ))}
      </div>
      {assign && <AssignDialog t={assign} onClose={() => setAssign(null)} onSaved={() => { setAssign(null); void load(); }} />}
    </Screen>
  );
}
