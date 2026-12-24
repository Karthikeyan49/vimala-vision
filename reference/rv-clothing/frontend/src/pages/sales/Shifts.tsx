import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { CheckCircle2, MapPin, Monitor, Plus, Printer, Store, UserRound } from "lucide-react";
import { FigureRow, Screen } from "@/components/erp/Screen";
import { DrawerSection, Facts, RecordDrawer } from "@/components/erp/RecordDrawer";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { Pipeline } from "@/components/erp/Pipeline";
import { LocationSelect } from "@/components/erp/Pickers";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { DateRangeInput } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useAuth } from "@/contexts/AuthContext";
import { ownerSelfApproves } from "@/lib/permissions";
import { useServerList } from "@/hooks/useServerList";
import { useRecord } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { formatDateTime, inr } from "@/lib/format";
import type { CountsSummary } from "@/types/common";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { FiguresTable, MovesList, type CashMove, type ShiftFigures, type ShiftRow } from "./pos/shiftParts";
import { VouchersPanel } from "./Vouchers";
import { AdvancesScreen } from "@/pages/pos/Advances";
import { useSalesPageTitle } from "./useSalesPageTitle";

interface ListRow extends ShiftRow { bills: number; sales: number }
interface Detail extends ShiftRow { figures: ShiftFigures; snapshot: ShiftFigures | null; cash: CashMove[]; late_entries: number; closed_by: number | null }
type CounterView = "shifts" | "cash" | "vouchers" | "advances";

/** SL-07 Counter & Cash — shifts, cash in / out, credit vouchers (`SL-08`) and student advances & refunds (`SL-04`). */
export default function Shifts() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();

  const canShifts = can(["pos.use", "settlements.close", "settlements.approve"]);
  const canVouchers = can(["pos.use", "vouchers.manage"]);
  const canAdvances = can(["students.view", "advances.collect", "refunds.approve"]);

  const rawView = params.get("view") ?? (["cash", "vouchers", "advances", "shifts"].includes(params.get("tab") ?? "") ? params.get("tab") : null);
  const requested: CounterView = rawView === "cash" || rawView === "vouchers" || rawView === "advances" ? rawView : "shifts";
  const isAllowed = (v: CounterView) => (v === "shifts" || v === "cash" ? canShifts : v === "vouchers" ? canVouchers : canAdvances);
  const defaultView: CounterView = canShifts ? "shifts" : canVouchers ? "vouchers" : "advances";
  const view: CounterView = isAllowed(requested) ? requested : defaultView;

  useOpenRedirect((id) => (view === "vouchers" ? `/sales/vouchers/${id}` : `/sales/shifts/${id}`));
  useSalesPageTitle(location.pathname, view === "vouchers" ? "Credit Vouchers" : view === "advances" ? "Advances & Refunds" : view === "cash" ? "Cash in / out" : "Counter & Cash");

  // One panel at a time, so separate server lists never fight over URL query parameters.
  const pick = (v: string) => setParams(v === defaultView ? new URLSearchParams() : new URLSearchParams({ view: v }), { replace: true });
  const tabs = [
    ...(canShifts ? [{ value: "shifts", label: "Shifts", group: "Shifts & cash" }, { value: "cash", label: "Cash in / out", group: "Shifts & cash" }] : []),
    ...(canVouchers ? [{ value: "vouchers", label: "Credit vouchers", group: "Counter money" }] : []),
    ...(canAdvances ? [{ value: "advances", label: "Advances & refunds", group: "Counter money" }] : []),
  ];
  const topTabs = tabs.length > 1 ? <ListTabs ariaLabel="Counter and cash sections" value={view} onValueChange={pick} tabs={tabs} /> : null;

  if (view === "advances") return <AdvancesScreen topTabs={topTabs} />;

  return (
    <Screen code="SL-07" title="Counter & Cash"
      description={view === "vouchers" ? "Vouchers given for returns instead of cash, spent at any counter." : "Counter shifts, cash in / out and drops, X and Z reports, credit vouchers and student advances."}
      actions={
        view === "vouchers"
          ? (can("vouchers.manage") ? <Button onClick={() => navigate("/sales/vouchers/new")}><Plus className="h-4 w-4" /> Issue voucher</Button> : undefined)
          : (can("pos.use") && <Button variant="outline" asChild><Link to="/sales/pos"><Store className="h-4 w-4" /> Open a shift at the counter</Link></Button>)
      }>
      {topTabs}
      {view === "cash" ? <CashRegister /> : view === "vouchers" ? <VouchersPanel /> : <ShiftList />}
    </Screen>
  );
}

interface CashRow extends CashMove { shift_id: number; shift_no: string; location_name: string }
const CASH_TYPE: Record<string, string> = { paid_in: "Paid in", paid_out: "Paid out", drop: "Cash drop" };

/** Every paid-in, paid-out and cash drop at the counters (GET /pos/cash-movements), with the shift it belongs to. */
function CashRegister() {
  const list = useServerList<CashRow, { totals?: { paid_in: number; paid_out: number; drops: number } }>(listFetcher("/pos/cash-movements"),
    { defaultSort: "date", defaultDir: "desc", filterKeys: ["type", "from", "to", "location_id"] });
  const t = list.summary?.totals;
  const columns: Column<CashRow>[] = [
    { key: "no", label: "Entry", sortKey: "no", render: (r) => <div data-list-cell=""><p><strong>{r.entry_no}</strong><small>{r.shift_no} · {r.location_name}</small></p></div> },
    { key: "date", label: "When", sortKey: "date", render: (r) => formatDateTime(r.created_at) },
    { key: "type", label: "Type", render: (r) => <StatusBadge value={r.type} label={CASH_TYPE[r.type] ?? r.type} /> },
    { key: "what", label: "For", render: (r) => <span>{r.category ?? "—"}{r.reason && <span className="block text-xs text-muted-foreground">{r.reason}</span>}</span> },
    { key: "to", label: "To account", render: (r) => r.to_account_name ?? "—" },
    { key: "by", label: "By", render: (r) => r.by_name ?? "—" },
    { key: "amount", label: "Amount", sortKey: "amount", align: "right", render: (r) => inr(r.amount) },
  ];
  return (
    <div className="space-y-4">
      {t && <FigureRow items={[{ label: "Paid in", value: inr(t.paid_in) }, { label: "Paid out", value: inr(t.paid_out) }, { label: "Cash drops", value: inr(t.drops) }]} />}
      <ListShell list={list} columns={columns} searchPlaceholder="Entry, reason, category or shift…" rowHref={(r) => `/sales/shifts/${r.shift_id}`} itemLabel="entries"
        mainFilter={<LocationSelect value={Number(list.filters.location_id) || null} onChange={(id) => list.setFilter("location_id", id ? String(id) : "")} aria-label="Location" placeholder="All locations" types={["shop", "stall", "warehouse"]} includeInactive create={false} />}
        moreFilters={<>
          <Field label="Type"><NativeSelect value={list.filters.type} onChange={(v) => list.setFilter("type", v)} placeholder="All types"
            options={Object.entries(CASH_TYPE).map(([value, label]) => ({ value, label }))} /></Field>
          <DateRangeInput from={list.filters.from ?? ""} to={list.filters.to ?? ""} onChange={(from, to) => list.setFilters({ from, to })} />
        </>} />
    </div>
  );
}

function ShiftList() {
  const list = useServerList<ListRow, CountsSummary>(listFetcher("/pos/shifts"), { defaultSort: "opened", defaultDir: "desc", filterKeys: ["tab", "from", "to", "location_id"], tabKeys: ["tab"] });
  const counts = list.summary?.counts ?? {};
  const columns: Column<ListRow>[] = [
    { key: "no", label: "Shift", sortKey: "no", render: (r) => <div data-list-cell=""><p><strong>{r.shift_no}</strong><small>{r.device_name} · {r.location_name}</small></p></div> },
    { key: "cashier", label: "Cashier", render: (r) => r.cashier_name },
    { key: "opened", label: "Opened", sortKey: "opened", render: (r) => <span>{formatDateTime(r.opened_at)}{r.closed_at && <span className="block text-xs text-muted-foreground">closed {formatDateTime(r.closed_at)}</span>}</span> },
    { key: "sales", label: "Sales", align: "right", render: (r) => <span>{inr(r.sales)}<span className="block text-xs text-muted-foreground">{r.bills} bills</span></span> },
    { key: "counted", label: "Cash counted", align: "right", render: (r) => (r.counted_cash !== null ? <span>{inr(r.counted_cash)}<small className="block text-muted-foreground">Expected {inr(r.expected_cash ?? 0)}</small></span> : <small className="text-muted-foreground">Float {inr(r.opening_float)}</small>) },
    { key: "variance", label: "Difference", sortKey: "variance", align: "right", render: (r) => (r.variance === null ? "-" : Math.abs(r.variance) < 0.01 ? <span className="text-success">Balanced</span> : <span className="font-semibold text-destructive">{r.variance > 0 ? "+" : ""}{inr(r.variance)}</span>) },
    { key: "status", label: "Status", sortKey: "status", render: (r) => <><StatusBadge value={r.status === "closed" ? "pending_approval" : r.status} label={r.status === "closed" ? "Difference to approve" : undefined} />{r.z_label && <small className="block text-muted-foreground">{r.z_label}</small>}</> },
  ];
  return (
    <div>
      <ListTabs ariaLabel="Shift status" value={list.filters.tab ?? ""} onValueChange={(v) => list.setFilter("tab", v)}
        tabs={[{ value: "", label: "All", count: Object.values(counts).reduce((a, b) => a + (b ?? 0), 0) }, { value: "open", label: "Open", count: counts.open }, { value: "closed", label: "Difference to approve", count: counts.closed }, { value: "approved", label: "Closed", count: counts.approved }]} />
      <ListShell list={list} columns={columns} searchPlaceholder="Shift number, cashier or counter…" rowHref={(r) => `/sales/shifts/${r.id}`} rowLabel={(r) => r.shift_no} itemLabel="shifts"
        mainFilter={<LocationSelect value={Number(list.filters.location_id) || null} onChange={(id) => list.setFilter("location_id", id ? String(id) : "")} aria-label="Location" placeholder="All locations" types={["shop", "stall", "warehouse"]} includeInactive create={false} />}
        moreFilters={<DateRangeInput from={list.filters.from ?? ""} to={list.filters.to ?? ""} onChange={(from, to) => list.setFilters({ from, to })} />}
        rowActions={(r) => <DropdownMenuItem asChild><a href={`/print/z-report/${r.id}${r.status === "open" ? "?kind=x" : ""}`} target="_blank" rel="noreferrer"><Printer className="h-4 w-4" /> Print shift report</a></DropdownMenuItem>} />
    </div>
  );
}

export function ShiftDrawer({ id, onClose, onChanged }: { id: number | null; onClose: () => void; onChanged?: () => void }) {
  const { can, user, role } = useAuth();
  const { data: s, loading, error, reload } = useRecord<Detail>("/pos/shifts", id);
  const [approve, setApprove] = useState(false);
  const f = s?.status === "open" ? s.figures : s?.snapshot ?? s?.figures;
  const canApprove = s?.status === "closed" && can("settlements.approve") && (user?.user_id !== s.closed_by || ownerSelfApproves(role ?? user?.role));
  return (
    <RecordDrawer open={id !== null} onOpenChange={(o) => !o && onClose()} loading={loading} error={error} wide title={s ? `Shift ${s.shift_no}` : "Shift"}
      figures={s && f ? [
        { label: "Net sales", value: inr(f.net), sub: `${f.bills} bills` },
        { label: "Expected cash", value: inr(s.expected_cash ?? f.expected.cash) },
        { label: "Cash counted", value: s.counted_cash !== null ? inr(s.counted_cash) : "—" },
        { label: "Difference", value: s.variance === null ? "—" : Math.abs(s.variance) < 0.01 ? "Balanced" : inr(s.variance), tone: s.variance === null ? undefined : Math.abs(s.variance) < 0.01 ? "good" : "warn" },
      ] : undefined}
      next={s?.status === "open" ? <NextStepBanner step={{ title: "Count the cash and close the shift", detail: "", action: "close" }}
        action={can("pos.use") ? <Button size="sm" asChild><Link to="/sales/pos"><Store className="h-4 w-4" /> Open the counter</Link></Button> : null} />
        : s?.status === "closed" && <NextStepBanner step={{ title: "Review the cash difference", detail: s.variance_reason ?? "", action: "approve" }}
        action={canApprove ? <Button size="sm" onClick={() => setApprove(true)}><CheckCircle2 className="h-4 w-4" /> Approve difference</Button> : null} />}
      badge={s && <StatusBadge value={s.status === "closed" ? "pending_approval" : s.status} label={s.status === "closed" ? "Difference to approve" : undefined} />}
      facts={s ? [
        { label: "Cashier", icon: UserRound, value: s.cashier_name },
        { label: "Location", icon: MapPin, value: s.location_name },
        { label: "Counter", icon: Monitor, value: s.device_name },
      ] : undefined}
      actions={s && <>
        <Button size="sm" variant="outline" asChild><a href={`/print/z-report/${s.id}${s.status === "open" ? "?kind=x" : ""}`} target="_blank" rel="noreferrer"><Printer className="h-4 w-4" /> {s.status === "open" ? "X report" : `Z report ${s.z_label ?? ""}`}</a></Button>
      </>}>
      {s && f && <>
        <Facts cols={4} items={[["Opened", formatDateTime(s.opened_at)], ["Float", inr(s.opening_float)], ["Closed", s.closed_at ? `${formatDateTime(s.closed_at)}${s.closed_by_name ? ` · ${s.closed_by_name}` : ""}` : "Still open"], ["Z report", s.z_label],
          ["UPI counted / expected", s.counted_upi !== null ? `${inr(s.counted_upi)} / ${inr(s.expected_upi ?? 0)}` : null], ["Card counted / expected", s.counted_card !== null ? `${inr(s.counted_card)} / ${inr(s.expected_card ?? 0)}` : null],
          ["Reason for the difference", s.status === "closed" ? null : s.variance_reason], ["Approved by", s.approved_by_name ? `${s.approved_by_name}${s.notes ? ` · ${s.notes}` : ""}` : null]]} />
        {s.late_entries > 0 && <p className="rounded border border-warning/35 bg-warning/10 px-3 py-2 text-sm text-warning">{s.late_entries} {s.late_entries === 1 ? "bill or cash entry" : "bills or cash entries"} made offline came in after this shift was closed. They count in the shift but are not in its Z report.</p>}
        <Pipeline title="Shift progress" label="Shift progress" steps={[
          { key: "open", title: "Open", state: s.status === "open" ? "current" : "done", detail: formatDateTime(s.opened_at) },
          { key: "count", title: "Counted", state: s.status === "open" ? "todo" : "done", detail: s.closed_at ? formatDateTime(s.closed_at) : undefined },
          { key: "close", title: "Closed", state: s.status === "approved" ? "done" : s.status === "closed" ? "current" : "todo", detail: s.approved_at ? formatDateTime(s.approved_at) : undefined },
        ]} />
        <DrawerSection title={s.status === "open" ? "So far (X)" : "At the close (Z)"}><FiguresTable f={f} /></DrawerSection>
        <DrawerSection title="Cash in, out and drops"><MovesList moves={s.cash} /></DrawerSection>
        {(s.opening_denoms || s.closing_denoms) && (
          <DrawerSection title="Notes counted" aside>
            <div className="grid gap-4 text-sm sm:grid-cols-2">
              {[["At opening", s.opening_denoms], ["At close", s.closing_denoms]].map(([label, d]) => d ? (
                <div key={label as string}><p className="text-xs font-semibold uppercase text-muted-foreground">{label as string}</p>
                  {Object.entries(d as Record<string, number>).sort((a, b) => Number(b[0]) - Number(a[0])).map(([n, c]) => <p key={n} className="flex justify-between tabular-nums"><span>₹{n} × {c}</span><span>{inr(Number(n) * c)}</span></p>)}</div>
              ) : null)}
            </div>
          </DrawerSection>
        )}
      </>}
      {approve && s && <ReasonDialog title={`Approve the difference of ${inr(s.variance ?? 0)}`} submit="Approve" destructive={false} optional label="Note"
        description={`${s.closed_by_name ? `${s.closed_by_name} closed ${s.shift_no}` : `${s.shift_no} closed`} with ${inr(s.counted_cash ?? 0)} against ${inr(s.expected_cash ?? 0)} expected: ${s.variance_reason ?? "no reason given"}.`}
        onClose={() => setApprove(false)} onSubmit={async (note) => { const r = await api.post(`/pos/shifts/${s.id}/approve`, { note: note || null }); void reload(); onChanged?.(); return r; }} />}
    </RecordDrawer>
  );
}

