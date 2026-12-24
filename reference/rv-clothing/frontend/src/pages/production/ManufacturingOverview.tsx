import { Link, useNavigate } from "react-router-dom";
import { CheckCircle2, ChevronRight, Factory, GraduationCap, MapPin, RefreshCw, Truck, type LucideIcon } from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { StageRow } from "@/components/erp/StageRow";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { useScopedFilter } from "@/hooks/useScopedFilter";
import { formatDate } from "@/lib/format";
import { qty } from "@/lib/units";
import { cn } from "@/lib/utils";
import { StartProduction } from "./StartProduction";
import { stageLabel, type UnitSummary } from "@/pages/jobwork/jobwork";

interface QueueCard { id: number; wo_no: string; unit_name: string; school_name: string | null; status: string; expected_return_date: string | null; planned_pcs: number; good_pcs: number }
interface QueuePlan { id: number; plan_no: string; school_name: string; season: string; status: string; totals: { pending_release: number; in_production: number; fabric_to_purchase: number }; release_ready: { pieces: number } }
interface Overview {
  counts: Record<string, number>; queues: Record<string, QueueCard[]>; by_stage: Record<string, number>;
  plans: { counts: Record<string, number>; queues: Record<string, QueuePlan[]> };
  challans: { pending: number; flagged: number }; sample_limit: number;
}

export default function ManufacturingOverview() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [school] = useScopedFilter("school_id");
  const [location] = useScopedFilter("location_id");
  const { data, error, loading, reload } = useFetch<Overview>("/production-overview", { school_id: school || undefined, location_id: location || undefined });
  const planQueues = [["prepare", "Prepare the quota"], ["approval", "School Job Cards waiting for approval"], ["release", "Release work cards"], ["fabric", "School Job Cards waiting for material"], ["at_units", "School production at units"]];
  const cardQueues = [["overdue", "Late work cards"], ["to_issue", "Issue material to units"], ["draft", "Release draft work cards"], ["to_receive", "Receive finished pieces"], ["yield_approvals", "Yield approvals"], ["to_reconcile", "Reconcile and close"], ["at_units", "Work at units"]];
  const units = useFetch<UnitSummary[]>(can("production.view") ? "/work-orders/unit-summary" : null);
  const busy = (Array.isArray(units.data) ? units.data : []).filter((u) => u.open_cards > 0);
  /** Only what waits gets a box; the empty queues are one quiet line below. */
  const waiting = (counts: Record<string, number>, queues: string[][]) => queues.filter(([key]) => counts[key]);
  const idle = (counts: Record<string, number>, queues: string[][]) => queues.filter(([key]) => !counts[key]).map(([, title]) => title);
  const boxes = "gap-4 space-y-4 md:columns-2 xl:columns-3";
  return <Screen code="PR-10" title="Manufacturing overview" subtitle="What needs doing now" description="Approve the school quota, get material in, give out work cards, then follow and receive them. Press a line to open it."
    actions={<><StartProduction /><Button variant="outline" disabled={loading} onClick={() => { void reload(); if (can("production.view")) void units.reload(); }}><RefreshCw className="h-4 w-4" /> Refresh</Button></>}>
    {error && <p role="alert" className="rounded-lg border border-destructive p-4 text-sm text-destructive">{error}</p>}
    {loading && !data && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
    {data && <>
      {can("production.view") && <>
        <StageRow title="Open work cards by stage" stages={Object.entries(data.by_stage).map(([stage, count]) => ({ value: stage, label: stageLabel(stage), count }))} value="" onChange={(stage) => stage && navigate(`/production/work-orders?stage=${stage}&open=1`)} />
        <div className={boxes}>
          {waiting(data.counts, cardQueues).map(([key, title]) => <Queue key={key} title={title} icon={Factory} count={data.counts[key] ?? 0} late={key === "overdue"} rest={data.sample_limit}
            all={{ label: "Open Work Cards", to: `/production/work-orders?${key === "overdue" ? "overdue=1" : key === "draft" || key === "to_issue" ? "status=planned" : key === "to_reconcile" || key === "yield_approvals" ? "status=closed" : "open=1"}` }}
            rows={(data.queues[key] ?? []).map((w) => ({ id: w.id, to: `/production/work-orders/${w.id}`, name: w.wo_no, what: w.unit_name, sub: `${w.school_name ? `${w.school_name} · ` : ""}${w.planned_pcs > w.good_pcs ? `${qty(w.planned_pcs - w.good_pcs, "pc")} to come` : "all pieces back"} · back ${formatDate(w.expected_return_date)}` }))} />)}
          <Queue title="Pending job-work challans" icon={Truck} count={data.challans.pending} rest={data.sample_limit} note={data.challans.flagged > 0 ? `${data.challans.flagged} near or past the one-year limit.` : undefined}
            all={{ label: "Settle pending challans", to: "/production/work-orders?section=challans&tab=open" }} rows={[]} />
          {busy.length > 0 && <Queue title="Units at work" icon={MapPin} count={busy.length} rest={busy.length} all={{ label: "Open Work Cards", to: "/production/work-orders?open=1" }}
            rows={busy.map((u) => ({ id: u.id, to: `/production/work-orders?unit_id=${u.id}&open=1`, name: u.name, what: u.worker_name ?? "in-house", sub: `${u.open_cards} open · ${u.pending_pcs} pcs to come${u.overdue_cards ? ` · ${u.overdue_cards} late` : ""}` }))} />}
        </div>
      </>}
      {can(["production.plan", "production.approve"]) && <div className={boxes}>
        {waiting(data.plans.counts, planQueues).map(([key, title]) => <Queue key={key} title={title} icon={GraduationCap} count={data.plans.counts[key] ?? 0} rest={data.sample_limit}
          all={{ label: "Open School Job Cards", to: `/production/plans${key === "approval" ? "?status=pending_approval" : key === "prepare" ? "?status=draft" : ""}` }}
          rows={(data.plans.queues[key] ?? []).map((p) => ({ id: p.id, to: `/production/plans/${p.id}`, name: p.plan_no, what: p.school_name, sub: `${p.season} · ${key === "release" ? `${qty(p.release_ready.pieces, "pc")} ready` : key === "at_units" ? `${qty(p.totals.in_production, "pc")} at units` : key === "fabric" ? `${qty(p.totals.fabric_to_purchase, "m")} to buy · ${qty(p.totals.pending_release, "pc")} to give out` : p.status.replace(/_/g, " ")}` }))} />)}
      </div>}
      {(() => {
        const none = [...(can("production.view") ? idle(data.counts, cardQueues) : []), ...(can(["production.plan", "production.approve"]) ? idle(data.plans.counts, planQueues) : [])];
        return none.length > 0 && <p className="flex items-start gap-2 rounded-xl border bg-card px-4 py-3 text-sm text-muted-foreground"><CheckCircle2 aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-success" /><span>Nothing waiting in: {none.join(" · ")}</span></p>;
      })()}
      <p className="text-xs text-muted-foreground">For the chosen school and location. Each box shows up to {data.sample_limit} records.</p>
      {!can(["production.view", "production.plan", "production.approve"]) && <p className="text-sm text-muted-foreground">Open Cutting or Setup for your work.</p>}
    </>}
  </Screen>;
}

interface QueueRow { id: number; to: string; name: string; what: string; sub: string }

/** One thing that waits: how many, the first few, and the list with all of them. */
function Queue({ title, icon: Icon, count, late = false, note, rows, rest, all }: { title: string; icon: LucideIcon; count: number; late?: boolean; note?: string; rows: QueueRow[]; rest: number; all: { label: string; to: string } }) {
  return (
    <section aria-label={title} className="break-inside-avoid overflow-hidden rounded-xl border bg-card shadow-sm">
      <h2 className="flex items-center gap-2.5 border-b bg-muted/30 px-4 py-3 text-sm font-semibold">
        <Icon aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1">{title}</span>
        <span className={cn("grid h-6 min-w-6 place-items-center rounded-full px-1.5 text-xs tabular-nums", !count ? "bg-muted text-muted-foreground" : late ? "bg-destructive/10 text-destructive" : "bg-primary/10 text-primary")}>{count}</span>
      </h2>
      {rows.length > 0 && <ul className="divide-y">{rows.map((r) => (
        <li key={r.id}>
          <Link className="group flex items-center gap-2 px-4 py-2.5 text-sm transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" to={r.to}>
            <span className="min-w-0 flex-1"><strong className="text-primary">{r.name}</strong> · {r.what}<span className="block text-xs text-muted-foreground">{r.sub}</span></span>
            <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground/60 group-hover:text-primary" />
          </Link>
        </li>))}</ul>}
      {note && <p className="px-4 pt-3 text-sm font-medium text-warning">{note}</p>}
      <Link className={cn("block px-4 py-2.5 text-sm font-medium text-primary hover:underline", rows.length > 0 && "border-t")} to={all.to}>{all.label}{count > rest ? ` (${count})` : ""} →</Link>
    </section>
  );
}
