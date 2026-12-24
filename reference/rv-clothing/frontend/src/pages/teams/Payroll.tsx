import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, Banknote, CalendarDays, Check, CheckCircle2, Download, Eye, HandCoins, IndianRupee, Landmark, Lock, Pencil, Percent, Plus, Printer, RefreshCw, Trash2, Undo2, UserRound, Users, Wallet, X } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { DrawerSection, Facts, RecordDrawer } from "@/components/erp/RecordDrawer";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { NextStepBanner, type NextStep } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { Pipeline } from "@/components/erp/Pipeline";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { MiniTable } from "@/components/erp/MiniTable";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { CodeInput, DateInput, FieldGroup, MoneyInput, MonthInput, SegmentedControl, SwitchRow } from "@/components/forms";
import { LocationSelect, StaffSelect } from "@/components/erp/Pickers";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, formatDateTime, humanise, inr, todayIso } from "@/lib/format";
import type { CountsSummary } from "@/types/common";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { versionOf } from "@/lib/editVersion";

interface Run { pay_cycle?: "monthly" | "weekly"; period_from?: string | null; period_to?: string | null; id: number; run_no: string; month: string; month_label?: string; status: "draft" | "finalised" | "paid"; staff_count: number; total_earnings: number; total_deductions: number; total_net: number; created_by_name: string | null; created_at: string }
interface Line {
  id: number; staff_id: number; staff_code: string; staff_name: string; designation: string | null; salary_type: "monthly" | "daily" | "piece_rate"; piece_wages?: number; piece_count?: number; pending_overtime_minutes?: number; employer_pf?: number; employer_esi?: number; manual_fields?: string[] | null; monthly_salary: number; daily_rate: number; days_in_month: number;
  present: number; half_days: number; paid_leave: number; holidays: number; week_offs: number; absent: number; lop_days: number; paid_days: number;
  gross_earned: number; commission: number; overtime_minutes: number; overtime_amount: number; other_earnings: number; advance_recovery: number; pf_pct: number; pf: number; esi_pct: number; esi: number; other_deductions: number; net_pay: number;
  paid: boolean; paid_at: string | null; paid_via: string | null; account_name: string | null; notes: string | null; outstanding: number; bank_account: string | null; bank_ifsc: string | null;
}
interface RunDetail extends Run { lines: Line[]; paid_count: number; unpaid_net: number; attendance_changed: number; has_missing_bank: boolean; finalised_by_name: string | null; finalised_at: string | null; paid_by_name: string | null; generated_at: string | null; notes: string | null }
interface PayRow { id: number; code: string; name: string; role_title: string | null; location_name: string | null; is_active: boolean; joining_date: string | null; exit_date: string | null; salary_type: "monthly" | "daily" | "piece_rate"; monthly_salary: number; daily_rate: number; overtime_rate: number; pf_applicable: boolean; esi_applicable: boolean; bank_name: string | null; bank_account: string | null; bank_ifsc: string | null; is_salesperson: boolean; commission_pct: number }
interface Advance { id: number; adv_no: string; staff_id: number; staff_name: string; staff_code: string; amount: number; instalment: number; recovered_amount: number; outstanding: number; given_on: string; method: string; status: string; reason: string | null; account_name?: string | null; created_by_name?: string | null; recoveries?: { amount: number; recovered_on: string; run_no: string; month: string; run_id: number }[]; approval?: { status: string; decision_note: string | null; decided_by_name: string | null } | null; can_return?: boolean; can_decide?: boolean; returns?: { id: number; amount: number; returned_on: string; method: string; reason: string | null; account_name: string | null; returned_by_name: string | null }[] }

const lastMonth = () => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return d.toISOString().slice(0, 7); };
/** What a run is called on screen: the month for a monthly payroll, the days for a weekly wage run. */
const runLabel = (r: { month: string; pay_cycle?: string; period_from?: string | null; period_to?: string | null }) =>
  r.pay_cycle === "weekly" && r.period_from ? `${formatDate(r.period_from)} – ${formatDate(r.period_to)}` : monthLabel(r.month);
const monthLabel = (m: string) => new Date(`${m}-01T12:00:00`).toLocaleDateString("en-IN", { month: "long", year: "numeric" });

/** TM-07 Payroll — salary from attendance, commission, overtime, PF / ESI and advance recovery; finalise, pay, slips and the bank list. */
export default function Payroll() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") ?? "runs";
  const setTab = (t: string) => { const p = new URLSearchParams(params); if (t === "runs") p.delete("tab"); else p.set("tab", t); p.delete("sort"); p.delete("dir"); setParams(p, { replace: true }); };
  return (
    <Screen
      code="TM-07"
      title="Payroll"
      subtitle="Prepare, check, lock, then pay" description="Salary comes from attendance, with commission, overtime, PF, ESI and advances taken back. Print slips and the bank list here."
      actions={
        tab === "advances" && can("payroll.manage") ? (
          <Button onClick={() => navigate("/teams/payroll/advances/new")}>
            <Plus className="h-4 w-4" /> Give an advance
          </Button>
        ) : undefined
      }
    >
      <ListTabs ariaLabel="Payroll" value={tab} onValueChange={setTab} tabs={[{ value: "runs", label: "Payroll" }, { value: "setup", label: "Pay of each person" }, { value: "advances", label: "Salary advances" }]} />
      {tab === "runs" && <RunsTab />}
      {tab === "setup" && <SetupTab />}
      {tab === "advances" && <AdvancesTab />}
    </Screen>
  );
}

function RunsTab() {
  const { can } = useAuth();
  const list = useServerList<Run, CountsSummary & { unpaid_net?: number }>(listFetcher("/payroll/runs"), { defaultSort: "month", defaultDir: "desc", filterKeys: ["status"], tabKeys: ["status"] });
  const navigate = useNavigate();
  const [prepare, setPrepare] = useState(false);
  const [weekly, setWeekly] = useState(false);
  const counts = list.summary?.counts ?? {};
  useOpenRedirect((id) => `/teams/payroll/${id}`);
  const columns: Column<Run>[] = [
    { key: "month", label: "Period", sortKey: "month", render: (r) => <div data-list-cell=""><p><strong>{runLabel(r)}</strong><small>{r.run_no} · {r.pay_cycle === "weekly" ? "Weekly" : "Monthly"}</small></p></div> },
    { key: "people", label: "People", align: "right", render: (r) => r.staff_count },
    { key: "earn", label: "Earnings", align: "right", render: (r) => inr(r.total_earnings, 0) },
    { key: "ded", label: "Deductions", align: "right", render: (r) => inr(r.total_deductions, 0) },
    { key: "net", label: "Net pay", align: "right", render: (r) => <strong>{inr(r.total_net, 0)}</strong> },
    { key: "by", minor: true, label: "Prepared", sortKey: "created", render: (r) => <>{formatDate(r.created_at)}{r.created_by_name && <small className="block text-xs text-muted-foreground">by {r.created_by_name}</small>}</> },
    { key: "status", label: "Status", render: (r) => <StatusBadge value={r.status} /> },
  ];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ListTabs ariaLabel="Payroll status" value={list.filters.status ?? ""} onValueChange={(v) => list.setFilter("status", v)}
          tabs={[{ value: "", label: "All", count: counts.all }, { value: "draft", label: "Draft", count: counts.draft }, { value: "finalised", label: "To pay", count: counts.finalised }, { value: "paid", label: "Paid", count: counts.paid }]} />
        <span className="flex items-center gap-3 text-sm">{(list.summary?.unpaid_net ?? 0) > 0 && <span className="text-warning">Salaries still to pay: <strong>{inr(list.summary?.unpaid_net ?? 0)}</strong></span>}
          {can("payroll.manage") && <Button variant="outline" onClick={() => setWeekly(true)}><Plus className="h-4 w-4" /> New weekly wages</Button>}
          {can("payroll.manage") && <Button onClick={() => setPrepare(true)}><Plus className="h-4 w-4" /> Prepare payroll</Button>}</span>
      </div>
      <ListShell list={list} columns={columns} searchPlaceholder="Search payroll no…" rowHref={(r) => `/teams/payroll/${r.id}`} rowLabel={(r) => runLabel(r)} itemLabel="payrolls" empty="No payrolls here"
        rowActions={(r) => <>
          <DropdownMenuItem onSelect={() => navigate(`/teams/payroll/${r.id}`)}><Eye className="h-4 w-4" /> Open</DropdownMenuItem>
          {r.status !== "draft" && <DropdownMenuItem asChild><a href={`/print/salary-slips?run=${r.id}`} target="_blank" rel="noreferrer"><Printer className="h-4 w-4" /> Print all slips</a></DropdownMenuItem>}
        </>} />
      {weekly && <WeeklyDialog onClose={() => setWeekly(false)} onDone={(id) => { list.reload(); navigate(`/teams/payroll/${id}`); }} />}
      {prepare && (
        <PrepareDialog onClose={() => setPrepare(false)} onDone={(id) => { list.reload(); navigate(`/teams/payroll/${id}`); }} />
      )}
    </div>
  );
}

function PrepareDialog({ onClose, onDone }: { onClose: () => void; onDone: (id: number) => void }) {
  const [month, setMonth] = useState(lastMonth());
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Prepare payroll" size="sm" submitLabel="Prepare from attendance"
      description="Builds each person's line from the month's attendance, leave, holidays, counter commission and active advances. You can adjust it before finalising."
      onSubmit={async () => {
        const r = await api.post<{ id: number; skipped: { name: string; reason: string }[] }>("/payroll/runs", { month });
        if (r.data.skipped?.length) toast.info(`Left out: ${r.data.skipped.slice(0, 5).map((s) => `${s.name} (${s.reason})`).join(", ")}${r.data.skipped.length > 5 ? "…" : ""}`, { duration: 10000 });
        onDone(r.data.id);
        return r;
      }}>
      <Field label="Month" required><MonthInput value={month} max={lastMonth()} onChange={setMonth} /></Field>
    </FormDialog>
  );
}

/** The Monday and Saturday of last week, as YYYY-MM-DD. */
function lastWeek(): [string, string] {
  const d = new Date();
  const monday = new Date(d);
  monday.setDate(d.getDate() - ((d.getDay() + 6) % 7) - 7);
  const sat = new Date(monday);
  sat.setDate(monday.getDate() + 5);
  const f = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  return [f(monday), f(sat)];
}

/** PB1 — a weekly wage run: piece wages from the stage records of the days chosen, plus daily-wage people if asked. */
function WeeklyDialog({ onClose, onDone }: { onClose: () => void; onDone: (id: number) => void }) {
  const [week] = useState(lastWeek);
  const [from, setFrom] = useState(week[0]);
  const [to, setTo] = useState(week[1]);
  const [unit, setUnit] = useState<number | null>(null);
  const [daily, setDaily] = useState(false);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="New weekly wage run" size="sm" submitLabel="Prepare the wage run"
      description="Pays piece-rate people for the pieces they finished at Work card stages in these days (and daily-wage people for the days they worked, if you tick it). Stage wages already paid are never paid twice."
      onSubmit={async () => {
        const r = await api.post<{ id: number; skipped: { name: string; reason: string }[] }>("/payroll/runs", {
          pay_cycle: "weekly", period_from: from, period_to: to, ...(unit ? { location_id: unit } : {}), salary_types: daily ? ["piece_rate", "daily"] : ["piece_rate"],
        });
        if (r.data.skipped?.length) toast.info(`Left out: ${r.data.skipped.slice(0, 5).map((s) => `${s.name} (${s.reason})`).join(", ")}${r.data.skipped.length > 5 ? "…" : ""}`, { duration: 10000 });
        onDone(r.data.id);
        return r;
      }}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="From (Monday)" required><DateInput value={from} onChange={setFrom} max={todayIso()} /></Field>
        <Field label="To (Saturday)" required><DateInput value={to} onChange={setTo} max={todayIso()} /></Field>
      </div>
      <Field label="Only this unit" hint="Empty = every unit you can see"><LocationSelect value={unit} onChange={setUnit} types={["unit", "warehouse", "shop"]} placeholder="Every unit" /></Field>
      <SwitchRow label="Include daily-wage people" hint="Paid for the days they were present in these dates" checked={daily} onChange={setDaily} />
    </FormDialog>
  );
}

/** The amounts behind one column of a person's pay, each with its name; nothing when all are zero. */
function Parts({ rows }: { rows: [string, number | null | undefined, string?][] }) {
  const some = rows.filter(([, amount, more]) => amount || more);
  return some.length ? <>{some.map(([name, amount, more]) => (
    <span key={name} className="block text-xs"><span className="text-muted-foreground">{name}{more ? ` (${more})` : ""}</span> {amount ? inr(amount) : ""}</span>
  ))}</> : <span className="text-xs text-muted-foreground">—</span>;
}

export function RunDrawer({ id, onClose, onChanged }: { id: number | null; onClose: () => void; onChanged: () => void }) {
  const { can } = useAuth();
  const { data: run, loading, error, reload } = useFetch<RunDetail>(id ? `/payroll/runs/${id}` : null);
  const r = run && run.id === id ? run : null;
  const [mode, setMode] = useState<"reopen" | "pay" | null>(null);
  const [edit, setEdit] = useState<Line | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const manage = can("payroll.manage");
  const refresh = () => { void reload(); onChanged(); };
  const act = async (path: string, ok: string, body: object = {}, ask?: { title: string; body?: string; confirmLabel: string }) => {
    if (ask && !(await confirmAction(ask))) return;
    try {
      const res = await api.post<{ kept_manual?: { staff: string; fields: string[] }[] } | null>(path, body);
      toast.success(res.message ?? ok);
      const kept = res.data?.kept_manual ?? [];
      if (kept.length) toast.info(`Kept the figures typed by hand for ${kept.length} ${kept.length === 1 ? "person" : "people"}: ${kept.slice(0, 5).map((k) => `${k.staff} (${k.fields.join(", ")})`).join("; ")}${kept.length > 5 ? "…" : ""}`, { duration: 12000 });
      refresh();
    } catch (e) { toast.error(errorMessage(e)); }
  };
  const remove = async () => { if (!r || !(await confirmAction({ title: "Delete draft payroll?", body: monthLabel(r.month), confirmLabel: "Delete", destructive: true }))) return; try { await api.delete(`/payroll/runs/${r.id}`); toast.success("Draft deleted"); onChanged(); onClose(); } catch (e) { toast.error(errorMessage(e)); } };
  const bankCsv = async () => {
    if (!r) return;
    try {
      const b = await api.get<{ rows: { staff_code: string; name: string; bank_name: string | null; account: string | null; ifsc: string | null; amount: number; narration: string; paid: boolean; missing_bank: boolean }[]; missing: number }>(`/payroll/runs/${r.id}/bank-transfer`, { unpaid: 1 });
      const rows = b.data.rows.filter((x) => !x.missing_bank);
      const csv = ["Name,Account number,IFSC,Amount,Narration,Code", ...rows.map((x) => [x.name, x.account, x.ifsc, x.amount.toFixed(2), x.narration, x.staff_code].map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(","))].join("\n");
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
      const a = document.createElement("a"); a.href = url; a.download = `${r.run_no}-bank-transfer.csv`; a.click(); URL.revokeObjectURL(url);
      if (b.data.missing) toast.warning(`${b.data.missing} person(s) have no bank details — pay them in cash or add their bank under Pay of each person.`);
    } catch (e) { toast.error(errorMessage(e)); }
  };
  const lines = r?.lines ?? [];
  const toPay = lines.filter((l) => l.net_pay > 0).length;
  const finalise = () => r && act(`/payroll/runs/${r.id}/finalise`, "Finalised", {}, { title: `Finalise ${runLabel(r)} payroll?`, body: "Locks salary lines and records payable amounts. You can still reopen while unpaid.", confirmLabel: "Finalise" });
  const step: NextStep | null = !r ? null
    : r.status === "draft" ? { title: "Check each person's pay, then finalise", detail: "Finalise locks the figures. You can still reopen it while nobody is paid.", action: manage ? "finalise" : null }
      : r.status === "finalised" ? { title: `${inr(r.unpaid_net)} still to pay`, detail: picked.length ? `${picked.length} chosen in the list below.` : "Pay everyone at once, or tick people in the list below.", action: manage ? "pay" : null }
        : { title: "Everyone is paid", detail: r.paid_by_name ? `Paid by ${r.paid_by_name}.` : "Nothing more to do.", action: null, done: true };
  return (
    <RecordDrawer open={id !== null} onOpenChange={(o) => { if (!o) { setPicked([]); onClose(); } }} loading={loading && !r} error={error} wide title={r ? `${r.pay_cycle === "weekly" ? "Wage run" : "Payroll"} ${runLabel(r)}` : "Payroll"}
      badge={r && <StatusBadge value={r.status} />} subtitle={r && `${r.run_no} · ${r.pay_cycle === "weekly" ? "Weekly" : "Monthly"} · ${r.staff_count} people`}
      icon={Banknote}
      facts={r ? [
        { icon: Users, label: "People", value: r.staff_count },
        { icon: CalendarDays, label: "Prepared", value: formatDateTime(r.generated_at ?? r.created_at) },
        ...(r.created_by_name ? [{ icon: UserRound, label: "Prepared by", value: r.created_by_name }] : []),
      ] : undefined}
      figures={r ? [
        { label: "Earnings", value: inr(r.total_earnings), sub: "before deductions", icon: IndianRupee },
        { label: "Deductions", value: inr(r.total_deductions), sub: "advances, PF, ESI and other", icon: Percent },
        { label: "Net pay", value: inr(r.total_net), sub: "what people get", icon: Wallet },
        { label: "Still to pay", value: inr(r.unpaid_net), sub: `${r.paid_count} of ${toPay} paid`, icon: HandCoins, tone: r.unpaid_net <= 0 ? "good" : r.status === "draft" ? "default" : "warn" },
      ] : undefined}
      next={step ? <NextStepBanner step={step} action={step.action === "finalise" ? <Button onClick={finalise}><Lock className="h-4 w-4" /> Finalise</Button>
        : step.action === "pay" ? <Button onClick={() => setMode("pay")}><Banknote className="h-4 w-4" /> Pay {picked.length ? `${picked.length} selected` : "all unpaid"}</Button> : undefined} /> : undefined}
      actions={r && <>
        {r.status !== "draft" && <Button size="sm" variant="outline" onClick={bankCsv}><Download className="h-4 w-4" /> Bank list</Button>}
        {r.status !== "draft" && <Button size="sm" variant="outline" asChild><a href={`/print/salary-slips?run=${r.id}`} target="_blank" rel="noreferrer"><Printer className="h-4 w-4" /> All slips</a></Button>}
        {manage && r.status === "draft" && <Button size="sm" variant="outline" onClick={() => act(`/payroll/runs/${r.id}/regenerate`, "Rebuilt", {}, { title: `Rebuild ${runLabel(r)} payroll?`, body: "Replaces current draft calculations using latest attendance, advances and commissions.", confirmLabel: "Rebuild" })}><RefreshCw className="h-4 w-4" /> Rebuild from attendance</Button>}
        {manage && r.status === "finalised" && r.paid_count === 0 && <Button size="sm" variant="outline" onClick={() => setMode("reopen")}><Undo2 className="h-4 w-4" /> Reopen</Button>}
        {manage && r.status === "draft" && <Button size="sm" variant="destructiveOutline" onClick={remove}><Trash2 className="h-4 w-4" /> Delete</Button>}
      </>}>
      {r && <>
        {r.attendance_changed > 0 && r.status === "draft" && <p className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />Attendance of {r.attendance_changed} person(s) changed after this payroll was prepared. Rebuild it to take the changes in.</p>}
        {r.has_missing_bank && r.status !== "draft" && <p className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />Some people have no bank details — they are left off the bank list.</p>}
        {r.status === "draft" && (() => {
          const waiting = lines.filter((l) => (l.pending_overtime_minutes ?? 0) > 0);
          const mins = waiting.reduce((t, l) => t + (l.pending_overtime_minutes ?? 0), 0);
          return mins > 0 ? <p className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />{mins} min of overtime ({waiting.length} {waiting.length === 1 ? "person" : "people"}) waits for approval and is not paid. Approve it in Attendance, then rebuild.</p> : null;
        })()}
        <Pipeline title="Payroll progress" label="Payroll progress" steps={[
          { key: "draft", title: "Draft", state: r.status === "draft" ? "current" : "done" },
          { key: "finalised", title: "Finalised", state: r.status === "draft" ? "todo" : r.status === "finalised" ? "current" : "done", detail: r.finalised_at ? `${formatDateTime(r.finalised_at)}${r.finalised_by_name ? ` · ${r.finalised_by_name}` : ""}` : undefined },
          { key: "paid", title: "Paid", state: r.status === "paid" ? "done" : "todo", detail: r.paid_by_name ?? undefined },
        ]} />
        <DrawerSection title="People">
          <MiniTable<Line>
            rows={lines}
            columns={[
              ...(r.status === "finalised" && manage
                ? [{
                    label: "",
                    render: (l: Line) =>
                      !l.paid && l.net_pay > 0 ? (
                        <Checkbox
                          aria-label={`Select ${l.staff_name}`}
                          checked={picked.includes(l.id)}
                          onCheckedChange={() => setPicked((p) => (p.includes(l.id) ? p.filter((x) => x !== l.id) : [...p, l.id]))}
                        />
                      ) : null,
                  }]
                : []),
              {
                label: "Person",
                render: (l) => (
                  <div className="text-xs">
                    <span className="font-medium">{l.staff_name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {l.staff_code} · {l.salary_type === "monthly" ? `${inr(l.monthly_salary, 0)}/month` : l.salary_type === "piece_rate" ? "piece rate" : `${inr(l.daily_rate, 0)}/day`}
                      {l.notes ? ` · ${l.notes}` : ""}
                    </span>
                  </div>
                ),
              },
              {
                label: "Paid days",
                align: "right",
                render: (l) => (
                  <span
                    className="text-xs"
                    title={`Present ${l.present}, half days ${l.half_days}, paid leave ${l.paid_leave}, holidays ${l.holidays}, weekly offs ${l.week_offs}, absent ${l.absent}, unpaid days in all ${l.lop_days}`}
                  >
                    {l.paid_days}
                    <span className="block text-xs text-muted-foreground">
                      of {l.days_in_month}{l.lop_days > 0 ? ` · ${l.lop_days} unpaid` : ""}
                    </span>
                  </span>
                ),
              },
              { label: "Salary", align: "right", render: (l) => <span className="text-xs">{l.salary_type === "piece_rate" ? "" : inr(l.gross_earned)}</span> },
              { label: "Added", align: "right", render: (l) => <Parts rows={[["Piece wages", l.piece_wages, l.piece_count ? `${l.piece_count} pcs` : ""], ["Commission", l.commission], ["Overtime", l.overtime_amount], ["Other", l.other_earnings]]} /> },
              {
                label: "Advance",
                align: "right",
                render: (l) => (
                  <span className="text-xs">
                    {l.advance_recovery ? inr(l.advance_recovery) : ""}
                    {l.outstanding > 0 && <span className="block text-xs text-muted-foreground">owes {inr(l.outstanding, 0)}</span>}
                  </span>
                ),
              },
              { label: "Taken off", align: "right", render: (l) => <Parts rows={[["PF", l.pf], ["ESI", l.esi], ["Other", l.other_deductions]]} /> },
              {
                label: "Net pay",
                align: "right",
                render: (l) => (
                  <span className="text-xs font-semibold">
                    {inr(l.net_pay)}
                    {l.paid && <span className="block text-xs font-normal text-success">paid {l.paid_via}</span>}
                  </span>
                ),
              },
              ...((manage && r.status === "draft") || r.status !== "draft"
                ? [{
                    label: "",
                    align: "right" as const,
                    render: (l: Line) => (
                      <span className="inline-flex whitespace-nowrap gap-1">
                        {manage && r.status === "draft" && (
                          <Button size="icon" variant="outline" className="h-7 w-7" aria-label={`Adjust ${l.staff_name}`} onClick={() => setEdit(l)}>
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                        )}
                        {r.status !== "draft" && (
                          <Button size="icon" variant="outline" className="h-7 w-7" aria-label={`Slip of ${l.staff_name}`} asChild>
                            <a href={`/print/salary-slips/${l.id}`} target="_blank" rel="noreferrer">
                              <Printer className="h-3.5 w-3.5" />
                            </a>
                          </Button>
                        )}
                      </span>
                    ),
                  }]
                : []),
            ]}
          />
          {lines.some((l) => l.piece_count) && <p className="mt-1 text-xs text-muted-foreground">{lines.reduce((t, l) => t + (l.piece_count ?? 0), 0)} finished pcs in all. Their piece wages are under Added.</p>}
          <p className="mt-1 text-xs text-muted-foreground">Monthly: salary × paid days ÷ days in the month. Daily: rate × paid days. Paid days = present + half days ÷ 2 + paid leave + holidays + weekly offs.</p>
        </DrawerSection>
      </>}
      {edit && r && <LineDialog line={edit} onClose={() => setEdit(null)} onDone={refresh} />}
      {mode === "reopen" && r && <ReasonDialog title={`Reopen ${r.run_no}`} submit="Reopen as draft" description="Advance recoveries are given back; the payroll can be rebuilt and finalised again." onClose={() => setMode(null)}
        onSubmit={async (reason) => { const res = await api.post(`/payroll/runs/${r.id}/reopen`, { reason }); refresh(); return res; }} />}
      {mode === "pay" && r && <PayDialog run={r} lineIds={picked} onClose={() => setMode(null)} onDone={() => { setPicked([]); refresh(); }} />}
    </RecordDrawer>
  );
}

function LineDialog({ line, onClose, onDone }: { line: Line; onClose: () => void; onDone: () => void }) {
  const keys = ["commission", "overtime_amount", "other_earnings", "advance_recovery", "pf", "esi", "other_deductions"] as const;
  const labels: Record<(typeof keys)[number], string> = { commission: "Commission", overtime_amount: "Overtime", other_earnings: "Other earnings (bonus…)", advance_recovery: "Advance recovery", pf: "PF", esi: "ESI", other_deductions: "Other deductions (fine…)" };
  const [f, setF] = useState<Record<string, string>>(() => Object.fromEntries([...keys.map((k) => [k, String(line[k] ?? 0)]), ["notes", line.notes ?? ""]]));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const n = (k: string) => Number(f[k] || 0);
  const net = line.gross_earned + n("commission") + n("overtime_amount") + n("other_earnings") - n("advance_recovery") - n("pf") - n("esi") - n("other_deductions");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Adjust ${line.staff_name}`} size="md" onFieldErrors={setErrors} description={`Salary earned ${inr(line.gross_earned)} for ${line.paid_days} paid days. ${line.outstanding > 0 ? `Owes ${inr(line.outstanding)} in advances.` : ""}`}
      onSubmit={async () => { const r = await api.put(`/payroll/lines/${line.id}`, { ...Object.fromEntries(keys.map((k) => [k, n(k)])), notes: f.notes || null, version: versionOf(line) }); onDone(); return r; }}>
      <div className="grid grid-cols-2 gap-3">
        {keys.map((k) => <Field key={k} label={labels[k]} error={errors[k]}><MoneyInput value={f[k]} onChange={(v) => setF({ ...f, [k]: v })} /></Field>)}
        <Field label="Note" className="col-span-2"><Input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="e.g. Diwali bonus, uniform damage" /></Field>
      </div>
      <p className="text-right text-sm">Net pay <strong className="text-lg tabular-nums">{inr(net)}</strong></p>
    </FormDialog>
  );
}

function PayDialog({ run, lineIds, onClose, onDone }: { run: RunDetail; lineIds: number[]; onClose: () => void; onDone: () => void }) {
  const { data: accounts } = useFetch<{ id: number; code: string; name: string; type: string }[]>("/payroll/accounts");
  const [method, setMethod] = useState<"bank" | "cash" | "upi">("bank");
  const [account, setAccount] = useState<number | null>(null);
  const [paidOn, setPaidOn] = useState(todayIso());
  const lines = run.lines.filter((l) => !l.paid && l.net_pay > 0 && (!lineIds.length || lineIds.includes(l.id)));
  const total = lines.reduce((s, l) => s + l.net_pay, 0);
  const options = (accounts ?? []).filter((a) => a.type === method);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Pay ${lines.length} salar${lines.length === 1 ? "y" : "ies"} · ${inr(total)}`} confirmSubmit={{ title: (`Pay ${lines.length} salar${lines.length === 1 ? "y" : "ies"} · ${inr(total)}`) + "?", body: `${inr(total)} will be recorded as paid for ${lines.length} selected salaries.`, confirmLabel: "Mark paid" }} size="md" submitLabel="Mark paid"
      description="Records the payment and the money leaving the chosen account. Pay by bank after uploading the bank list."
      onSubmit={async ({ idempotencyKey }) => { const r = await api.post(`/payroll/runs/${run.id}/pay`, { method, account_id: account, paid_on: paidOn, line_ids: lineIds.length ? lineIds : undefined }, { idempotencyKey }); onDone(); return r; }}>
      <SegmentedControl ariaLabel="Paid by" value={method} onChange={(v) => { setMethod(v); setAccount(null); }} options={[{ value: "bank", label: "Bank transfer" }, { value: "cash", label: "Cash" }, { value: "upi", label: "UPI" }]} />
      <div className="grid grid-cols-2 gap-3">
        <Field label="From account" hint="Empty = the usual one"><NativeSelect value={account ?? ""} onChange={(v) => setAccount(v ? Number(v) : null)} placeholder="Usual account" options={options.map((a) => ({ value: a.id, label: a.name }))} /></Field>
        <Field label="Paid on"><DateInput value={paidOn} max={todayIso()} presets={["today", "yesterday"]} onChange={setPaidOn} /></Field>
      </div>
      <MiniTable rows={lines} columns={[{ label: "Person", render: (l) => l.staff_name }, { label: "Bank", render: (l) => (l.bank_account ? `…${l.bank_account.slice(-4)}` : <span className="text-warning">no bank details</span>) }, { label: "Net pay", align: "right", render: (l) => inr(l.net_pay) }]} />
    </FormDialog>
  );
}

function SetupTab() {
  const { can } = useAuth();
  const list = useServerList<PayRow, CountsSummary & { missing_pay?: number; pf_pct?: number; esi_pct?: number }>(listFetcher("/payroll/staff"), { defaultSort: "name", filterKeys: ["missing", "status"] });
  const [edit, setEdit] = useState<PayRow | null>(null);
  const columns: Column<PayRow>[] = [
    { key: "name", label: "Person", sortKey: "name", render: (r) => <div data-list-cell=""><p><strong>{r.name}</strong><small>{r.code}{r.role_title ? ` · ${r.role_title}` : ""}{r.location_name ? ` · ${r.location_name}` : ""}</small></p></div> },
    { key: "pay", label: "Pay", align: "right", render: (r) => (r.salary_type === "piece_rate" ? <span>Piece rate</span> : (r.salary_type === "monthly" ? r.monthly_salary : r.daily_rate) > 0 ? <span>{r.salary_type === "monthly" ? `${inr(r.monthly_salary, 0)} / month` : `${inr(r.daily_rate, 0)} / day`}</span> : <span className="font-semibold text-warning">Not set</span>) },
    { key: "ot", label: "Overtime / hour", align: "right", render: (r) => (r.overtime_rate ? inr(r.overtime_rate, 0) : "-") },
    { key: "stat", label: "PF / ESI", render: (r) => [r.pf_applicable && "PF", r.esi_applicable && "ESI"].filter(Boolean).join(" · ") || "-" },
    { key: "comm", label: "Commission", align: "right", render: (r) => (r.is_salesperson ? `${r.commission_pct}%` : "-") },
    { key: "bank", label: "Bank", render: (r) => (r.bank_account ? <span className="text-xs">{r.bank_name ?? "Bank"} …{r.bank_account.slice(-4)}</span> : <span className="text-xs text-warning">Not filled</span>) },
    { key: "join", label: "Joined", sortKey: "joining", render: (r) => (r.joining_date ? formatDate(r.joining_date) : "-") },
  ];
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">PF {list.summary?.pf_pct ?? 0}% · ESI {list.summary?.esi_pct ?? 0}% of salary earned (Settings → Business rules)</p>
      <ListShell list={list} columns={columns} searchPlaceholder="Search name or code…" onRowClick={(r) => can("payroll.manage") && setEdit(r)} rowLabel={(r) => r.name} itemLabel="people" empty="Nobody here"
        mainFilter={<NativeSelect aria-label="Pay set or not" value={list.filters.missing ?? ""} onChange={(v) => list.setFilter("missing", v)} placeholder="Everyone" options={[{ value: "1", label: `Pay not set (${list.summary?.missing_pay ?? 0})` }]} />}
        rowActions={can("payroll.manage") ? (r) => <DropdownMenuItem onSelect={() => setEdit(r)}><Pencil className="h-4 w-4" /> Edit pay</DropdownMenuItem> : undefined} />
      {edit && <PayDialogSetup row={edit} onClose={() => setEdit(null)} onDone={list.reload} />}
    </div>
  );
}

function PayDialogSetup({ row, onClose, onDone }: { row: PayRow; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ salary_type: row.salary_type, monthly_salary: String(row.monthly_salary || ""), daily_rate: String(row.daily_rate || ""), overtime_rate: String(row.overtime_rate || ""), pf_applicable: row.pf_applicable, esi_applicable: row.esi_applicable, bank_name: row.bank_name ?? "", bank_account: "", bank_ifsc: row.bank_ifsc ?? "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Pay · ${row.name}`} size="md" onFieldErrors={setErrors}
      onSubmit={async () => {
        const body: Record<string, unknown> = { salary_type: f.salary_type, monthly_salary: Number(f.monthly_salary || 0), daily_rate: Number(f.daily_rate || 0), overtime_rate: Number(f.overtime_rate || 0), pf_applicable: f.pf_applicable, esi_applicable: f.esi_applicable };
        if (f.bank_account) Object.assign(body, { bank_name: f.bank_name || null, bank_account: f.bank_account, bank_ifsc: f.bank_ifsc });
        const r = await api.put(`/payroll/staff/${row.id}`, { ...body, version: versionOf(row) });
        onDone();
        return r;
      }}>
      <SegmentedControl ariaLabel="Salary type" value={f.salary_type} onChange={(v) => setF({ ...f, salary_type: v })} options={[{ value: "monthly", label: "Monthly salary" }, { value: "daily", label: "Daily wage" }, { value: "piece_rate", label: "Piece rate (stage wages)" }]} />
      <div className="grid grid-cols-2 gap-3">
        {f.salary_type === "monthly"
          ? <Field label="Monthly salary (₹)" error={errors.monthly_salary}><MoneyInput value={f.monthly_salary} onChange={(v) => setF({ ...f, monthly_salary: v })} /></Field>
          : f.salary_type === "daily"
            ? <Field label="Daily wage (₹)" error={errors.daily_rate}><MoneyInput value={f.daily_rate} onChange={(v) => setF({ ...f, daily_rate: v })} /></Field>
            : <p className="self-center text-sm text-muted-foreground">Paid for the pieces they finish at Work card stages — no monthly salary or daily rate.</p>}
        <Field label="Overtime per hour (₹)" error={errors.overtime_rate}><MoneyInput value={f.overtime_rate} onChange={(v) => setF({ ...f, overtime_rate: v })} /></Field>
      </div>
      <SwitchRow label="PF applies" checked={f.pf_applicable} onChange={(v) => setF({ ...f, pf_applicable: v })} />
      <SwitchRow label="ESI applies" checked={f.esi_applicable} onChange={(v) => setF({ ...f, esi_applicable: v })} />
      <div className="grid grid-cols-3 gap-3">
        <Field label="Bank" error={errors.bank_name}><Input value={f.bank_name} onChange={(e) => setF({ ...f, bank_name: e.target.value })} placeholder="e.g. State Bank of India" /></Field>
        <Field label={row.bank_account ? `Account (now …${row.bank_account.slice(-4)})` : "Account number"} hint={row.bank_account ? "Type only to change it" : undefined} error={errors.bank_account}><Input className="max-w-xs" inputMode="numeric" value={f.bank_account} onChange={(e) => setF({ ...f, bank_account: e.target.value.replace(/\D/g, "") })} placeholder="e.g. 123456789012" /></Field>
        <Field label="IFSC" error={errors.bank_ifsc}><CodeInput length={11} value={f.bank_ifsc} onChange={(v) => setF({ ...f, bank_ifsc: v })} placeholder="e.g. SBIN0001234" /></Field>
      </div>
    </FormDialog>
  );
}

function AdvancesTab() {
  const { can } = useAuth();
  const manage = can("payroll.manage");
  const list = useServerList<Advance, CountsSummary & { outstanding?: number }>(listFetcher("/salary-advances"), { defaultSort: "created", defaultDir: "desc", filterKeys: ["status"], tabKeys: ["status"] });
  const navigate = useNavigate();
  const counts = list.summary?.counts ?? {};
  useOpenRedirect((id) => `/teams/payroll/advances/${id}`);
  const columns: Column<Advance>[] = [
    { key: "no", label: "Advance", sortKey: "created", render: (r) => <div data-list-cell=""><p><strong>{r.adv_no}</strong><small>{humanise(r.method)}</small></p></div> },
    { key: "given", label: "Given on", sortKey: "given", render: (r) => formatDate(r.given_on) },
    { key: "who", label: "Person", sortKey: "staff", render: (r) => <><span className="font-medium">{r.staff_name}</span><small className="block text-xs text-muted-foreground">{r.staff_code}</small></> },
    { key: "amount", label: "Amount", sortKey: "amount", align: "right", render: (r) => inr(r.amount, 0) },
    { key: "inst", label: "Monthly recovery", align: "right", render: (r) => inr(r.instalment, 0) },
    { key: "out", label: "Still owed", align: "right", render: (r) => <strong>{inr(r.outstanding, 0)}</strong> },
    { key: "status", label: "Status", render: (r) => <StatusBadge value={r.status} /> },
  ];
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ListTabs ariaLabel="Advance status" value={list.filters.status ?? ""} onValueChange={(v) => list.setFilter("status", v)}
          tabs={[{ value: "", label: "All", count: counts.all }, { value: "pending_approval", label: "Waiting", count: counts.pending_approval }, { value: "active", label: "Being recovered", count: counts.active }, { value: "recovered", label: "Recovered", count: counts.recovered }]} />
        <span className="flex items-center gap-3 text-sm">Owed in all: <strong>{inr(list.summary?.outstanding ?? 0)}</strong></span>
      </div>
      <ListShell list={list} columns={columns} searchPlaceholder="Search person or advance no…" rowHref={(r) => `/teams/payroll/advances/${r.id}`} rowLabel={(r) => r.adv_no} itemLabel="advances" empty="No salary advances here"
        rowActions={(r) => <>
          <DropdownMenuItem onSelect={() => navigate(`/teams/payroll/advances/${r.id}`)}><Eye className="h-4 w-4" /> Open</DropdownMenuItem>
          {manage && r.status === "pending_approval" && <DropdownMenuItem onSelect={() => navigate(`/teams/payroll/advances/${r.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>}
        </>} />
    </div>
  );
}

/** PB1 — money that came back for an advance that was already paid out (instead of cancelling it). */
function ReturnAdvanceDialog({ a, onClose, onDone }: { a: Advance; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState(String(a.outstanding));
  const [on, setOn] = useState(todayIso());
  const [method, setMethod] = useState<"cash" | "bank" | "upi">("cash");
  const [account, setAccount] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const { data: accounts } = useFetch<{ id: number; code: string; name: string; type: string }[]>("/payroll/accounts");
  const options = (accounts ?? []).filter((x) => x.type === method);
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Record return · ${a.adv_no}`} size="sm" submitLabel="Record the return" onFieldErrors={setErrors}
      description={`${a.staff_name} still owes ${inr(a.outstanding)}. Use this when they hand the money back; it reduces what is owed and goes into the chosen account.`}
      confirmSubmit={{ title: "Record this return?", body: "The money is added to the account and the advance owed goes down. It cannot be undone." }}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(`/salary-advances/${a.id}/return`, { amount, returned_on: on, method, account_id: account ?? undefined, reason }, { idempotencyKey });
        onDone();
        return r;
      }}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Amount returned (₹)" required error={errors.amount} hint={`At most ${inr(a.outstanding)}`}><MoneyInput value={amount} onChange={setAmount} /></Field>
        <Field label="Returned on" required error={errors.returned_on}><DateInput value={on} max={todayIso()} presets={["today", "yesterday"]} onChange={setOn} /></Field>
      </div>
      <Field label="How it came back" required><SegmentedControl ariaLabel="How it came back" value={method} onChange={(v) => { setMethod(v); setAccount(null); }} options={[{ value: "cash", label: "Cash" }, { value: "bank", label: "Bank" }, { value: "upi", label: "UPI" }]} /></Field>
      <Field label="Into account" hint="Empty = the usual one"><NativeSelect value={account ?? ""} onChange={(v) => setAccount(v ? Number(v) : null)} placeholder="Usual account" options={options.map((x) => ({ value: x.id, label: x.name }))} /></Field>
      <Field label="Reason" required error={errors.reason}><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Left the job, repaid in full" /></Field>
    </FormDialog>
  );
}

export function AdvanceDrawer({ id, onClose, onChanged }: { id: number | null; onClose: () => void; onChanged: () => void }) {
  const { can } = useAuth();
  const { data, loading, error, reload } = useFetch<Advance & { can_decide?: boolean }>(id ? `/salary-advances/${id}` : null);
  const a = data && data.id === id ? data : null;
  const [mode, setMode] = useState<"approve" | "reject" | "cancel" | "return" | null>(null);
  const refresh = () => { void reload(); onChanged(); };
  const manage = can("payroll.manage");
  const decide = !!a && manage && a.status === "pending_approval" && a.can_decide !== false;
  const decidedBy = a?.approval?.decided_by_name;
  const step: NextStep | null = !a ? null
    : a.status === "pending_approval" ? { title: "This advance waits for approval", detail: decide ? "The money is paid out when you approve." : "Someone else has to approve it. The money is paid out then.", action: decide ? "approve" : null }
      : a.status === "active" ? { title: `${inr(a.outstanding)} still to come back`, detail: `${inr(a.instalment)} is taken from the salary each month.`, action: null }
        : a.status === "recovered" ? { title: "All the money came back", detail: "Nothing more to do.", action: null, done: true }
          : { title: `This advance is ${humanise(a.status).toLowerCase()}`, detail: a.approval?.decision_note ?? "No money is owed.", action: null, done: true };
  return (
    <RecordDrawer open={id !== null} onOpenChange={(o) => !o && onClose()} loading={loading && !a} error={error} title={a?.adv_no ?? "Advance"} badge={a && <StatusBadge value={a.status} />} subtitle={a && `${a.staff_name} (${a.staff_code})`} icon={HandCoins} eyebrow="Salary advance"
      facts={a ? [
        { icon: CalendarDays, label: "Given on", value: formatDate(a.given_on) },
        { icon: Landmark, label: "Paid from", value: a.account_name || "Usual account" },
        ...(a.created_by_name ? [{ icon: UserRound, label: "Asked by", value: a.created_by_name }] : []),
      ] : undefined}
      figures={a ? [
        { label: "Amount", value: inr(a.amount), sub: humanise(a.method), icon: IndianRupee },
        { label: "Taken each month", value: inr(a.instalment), sub: "from the salary", icon: CalendarDays },
        { label: "Came back", value: inr(a.recovered_amount), sub: `from ${(a.recoveries?.length ?? 0) + (a.returns?.length ?? 0)} payment${(a.recoveries?.length ?? 0) + (a.returns?.length ?? 0) === 1 ? "" : "s"}`, icon: CheckCircle2 },
        { label: "Still owed", value: inr(a.outstanding), sub: a.outstanding > 0 ? "to come back" : "nothing left", icon: Wallet, tone: a.outstanding > 0 ? "warn" : "good" },
      ] : undefined}
      next={step ? <NextStepBanner step={step} action={decide ? <Button onClick={() => setMode("approve")}><Check className="h-4 w-4" /> Approve & pay out</Button> : undefined} /> : undefined}
      side={a ? <Panel title="Details"><Facts cols={2} items={[
        ["Reason", a.reason],
        ["Decided by", decidedBy],
        ["Decision note", a.approval?.decision_note],
      ].filter(([, v]) => v) as [string, string][]} /></Panel> : undefined}
      actions={a && manage && <>
        {decide && <Button data-keep="" size="sm" variant="outline" onClick={() => setMode("reject")}><X className="h-4 w-4" /> Reject</Button>}
        <Button size="sm" variant="outline" disabled={a.status !== "pending_approval"} title={a.status !== "pending_approval" ? "Only a waiting advance can be changed. After that, correct it in payroll." : undefined} asChild={a.status === "pending_approval"}>{a.status === "pending_approval" ? <Link to={`/teams/payroll/advances/${a.id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link> : <><Pencil className="h-4 w-4" /> Edit</>}</Button>
        {a.can_return && <Button size="sm" variant="outline" onClick={() => setMode("return")}><Undo2 className="h-4 w-4" /> Record return</Button>}
        {a.status === "pending_approval" && a.recovered_amount === 0 && <Button size="sm" variant="destructiveOutline" onClick={() => setMode("cancel")}>Cancel advance</Button>}
      </>}>
      {a && <>
        <DrawerSection title="Taken from salary">
          <MiniTable rows={a.recoveries ?? []} defaultSort="recovered_on" defaultDir="desc" empty="Nothing taken yet" columns={[{ label: "Payroll", render: (r) => <Link className="text-primary hover:underline" to={`/teams/payroll/${r.run_id}`}>{monthLabel(r.month)} · {r.run_no}</Link> }, { label: "On", sortKey: "recovered_on", render: (r) => formatDate(r.recovered_on) }, { label: "Amount", align: "right", render: (r) => inr(r.amount) }]} />
        </DrawerSection>
        {!!a.returns?.length && (
          <DrawerSection title="Paid back directly">
            <MiniTable rows={a.returns} columns={[{ label: "On", render: (r) => formatDate(r.returned_on) }, { label: "Amount", align: "right", render: (r) => inr(r.amount) }, { label: "How", render: (r) => `${r.method}${r.account_name ? ` · ${r.account_name}` : ""}` }, { label: "Reason", render: (r) => r.reason ?? "—" }, { label: "Recorded by", render: (r) => r.returned_by_name ?? "—" }]} />
          </DrawerSection>
        )}
      </>}
      {mode === "return" && a && <ReturnAdvanceDialog a={a} onClose={() => setMode(null)} onDone={refresh} />}
      {mode && mode !== "return" && a && <ReasonDialog title={mode === "approve" ? `Approve ${a.adv_no}` : mode === "reject" ? `Reject ${a.adv_no}` : `Cancel ${a.adv_no}`} submit={mode === "approve" ? "Approve" : mode === "reject" ? "Reject" : "Cancel advance"}
        destructive={mode !== "approve"} optional={mode === "approve"} label={mode === "approve" ? "Note" : "Reason"} onClose={() => setMode(null)}
        onSubmit={async (note) => { const r = await api.post(`/salary-advances/${a.id}/${mode}`, mode === "cancel" ? { reason: note } : { note: note || null }); refresh(); return r; }} />}
    </RecordDrawer>
  );
}

export function AdvanceDialog({ onClose, onDone, onDirtyChange, initial }: { onClose: () => void; onDone: (id: number) => void; onDirtyChange?: (dirty: boolean) => void; initial?: Record<string, any> }) {
  const [f, setF] = useState({ staff_id: initial ? String(initial.staff_id) : "", amount: initial ? String(initial.amount) : "", instalment: initial ? String(initial.instalment) : "", method: initial?.method ?? "cash", reason: initial?.reason ?? "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  useEffect(() => {
    onDirtyChange?.(f.staff_id !== "" || f.amount !== "" || f.instalment !== "" || f.method !== "cash" || f.reason !== "");
  }, [f, onDirtyChange]);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={initial ? `Edit ${initial.adv_no}` : "Give a salary advance"} confirmSubmit={{ title: initial ? `Save changes to ${initial.adv_no}?` : "Give a salary advance?", body: "This salary advance will be sent for approval for the selected staff member.", confirmLabel: initial ? "Save changes" : "Send for approval" }} size="md" submitLabel={initial ? "Save changes" : "Send for approval"} onFieldErrors={setErrors}
      description="Someone else approves it; it is paid out on approval and recovered from each month's salary."
      onSubmit={async ({ idempotencyKey }) => { const body = { staff_id: Number(f.staff_id), amount: f.amount, instalment: f.instalment, method: f.method, reason: f.reason, given_on: initial?.given_on, account_id: initial?.method === f.method ? initial?.account_id : undefined, updated_at: initial?.updated_at }; const r = initial ? await api.put<{ id: number }>(`/salary-advances/${initial.id}`, body, { idempotencyKey }) : await api.post<{ id: number }>("/salary-advances", body, { idempotencyKey }); onDone(r.data.id); return r; }}>
      <FieldGroup title="Advance" cols={2}>
      <Field label="Person" required className="sm:col-span-2" error={errors.staff_id}>
        <StaffSelect
          value={f.staff_id ? Number(f.staff_id) : null}
          onChange={(v) => setF({ ...f, staff_id: v ? String(v) : "" })}
          placeholder="Search person by name or code…"
        />
      </Field>
        <Field label="Amount (₹)" required error={errors.amount}><MoneyInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} /></Field>
        <Field label="Take back per month (₹)" required error={errors.instalment}><MoneyInput value={f.instalment} onChange={(v) => setF({ ...f, instalment: v })} /></Field>
      <Field label="Pay out by" className="sm:col-span-2"><SegmentedControl ariaLabel="Paid by" value={f.method as "cash" | "bank" | "upi"} onChange={(v) => setF({ ...f, method: v })} options={[{ value: "cash", label: "Cash" }, { value: "bank", label: "Bank" }, { value: "upi", label: "UPI" }]} /></Field>
      <Field label="Reason" required className="sm:col-span-2" error={errors.reason}><Textarea rows={2} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="e.g. Medical expense, school fees" /></Field>
      </FieldGroup>
    </FormDialog>
  );
}
