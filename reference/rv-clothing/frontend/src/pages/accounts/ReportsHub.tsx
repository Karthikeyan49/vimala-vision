import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { BarChart3, Bookmark, Lock, Play, Trash2 } from "lucide-react";
import { Panel } from "@/components/erp/Panel";
import { Screen } from "@/components/erp/Screen";
import { Checks } from "@/components/erp/RecordDrawer";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Button } from "@/components/ui/button";
import { useFetch } from "@/hooks/useRecord";
import { api, qsFrom } from "@/lib/api/adminQuery";
import { confirmAction } from "@/lib/confirm";

interface ReportMeta { key: string; group: string; title: string; description: string; financial: boolean; basis?: "period" | "balance"; basis_label?: string }
interface SavedView { id: number; name: string; report_key: string; filters: Record<string, string> }

/** AC-03 Reports Hub — ready-made business reports with shared date, location, school and channel filters. */
export default function ReportsHub() {
  const navigate = useNavigate();
  const [group, setGroup] = useState("sales");
  const [nonce, setNonce] = useState(0);
  const { data } = useFetch<{ reports: ReportMeta[]; saved_views: SavedView[] }>("/reports", { n: nonce });
  const reports = (data?.reports ?? []).filter((r) => r.group === group);
  // Every group a report can be in (ReportController::catalog()); a group with no report for this role is hidden.
  const groups = [["sales", "Sales"], ["purchase", "Purchase"], ["stock", "Stock"], ["production", "Production"], ["accounts", "Accounts"], ["gst", "GST"], ["people", "People"]]
    .filter(([v]) => v === "sales" || (data?.reports ?? []).some((r) => r.group === v));
  return (
    <Screen code="AC-03" title="Reports Hub" description="Ready-made business reports with shared date, location, school and channel filters.">
      <div>
        <ListTabs ariaLabel="Report group" value={group} onValueChange={setGroup} tabs={groups.map(([v, l]) => ({ value: v, label: l, count: (data?.reports ?? []).filter((r) => r.group === v).length }))} />
        <div data-list-card="" className="grid gap-3 rounded-xl border bg-card p-4 shadow-sm sm:grid-cols-2 xl:grid-cols-3">
          {reports.map((r) => (
            <button key={r.key} type="button" onClick={() => navigate(`/reports/${r.key}`)} className="group flex cursor-pointer items-start gap-3 rounded-lg border border-input bg-card p-4 text-left shadow-xs transition-colors hover:border-primary/50 hover:bg-muted/30">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><BarChart3 className="h-5 w-5" /></span>
              <span className="min-w-0 flex-1"><span className="flex items-center gap-1 font-medium">{r.title}{r.financial && <Lock className="h-3 w-3 text-muted-foreground" aria-label="Financial" />}</span><span className="mt-0.5 block text-xs text-muted-foreground">{r.description}</span><span className={`mt-1.5 inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${r.basis === "balance" ? "border-warning/50 bg-warning/10 text-warning" : "border-primary/35 bg-primary/10 text-accent-foreground"}`}>{r.basis_label ?? (r.basis === "balance" ? "Current balances" : "Period figures")}</span></span>
              <Play className="h-4 w-4 shrink-0 text-muted-foreground group-hover:text-primary" />
            </button>
          ))}
          {!reports.length && <p className="col-span-full py-8 text-center text-sm text-muted-foreground">No reports in this group for your role.</p>}
        </div>
      </div>
      {!!data?.saved_views.length && (
        <Panel title="Saved views" icon={Bookmark}>
          <div className="flex flex-wrap gap-2">
            {data.saved_views.map((v) => (
              <span key={v.id} className="inline-flex items-center gap-1 rounded-full border border-input bg-card pl-3 pr-0.5 text-sm shadow-xs">
                <button type="button" className="flex cursor-pointer items-center gap-1 py-1 text-primary hover:underline" onClick={() => navigate(`/reports/${v.report_key}${qsFrom(v.filters)}`)}><Bookmark className="h-3.5 w-3.5 text-primary" /> {v.name}</button>
                <Button size="icon" variant="outline" className="h-7 w-7 rounded-full" aria-label="Delete view" onClick={async () => {
                  if (!(await confirmAction({ title: `Delete the saved view "${v.name}"?`, body: "The report itself stays; only this saved filter goes.", confirmLabel: "Delete", destructive: true }))) return;
                  await api.delete(`/report-views/${v.id}`); setNonce((n) => n + 1);
                }}><Trash2 className="h-3.5 w-3.5" /></Button>
              </span>
            ))}
          </div>
        </Panel>
      )}
      <Checks items={["Access follows your locations and role.", "Metres, pieces and rupees are totalled separately.", "Printed and exported figures match the on-screen filters.", "Each report says whether it shows figures for the dates chosen or the balances as they stand today."]} />
    </Screen>
  );
}
