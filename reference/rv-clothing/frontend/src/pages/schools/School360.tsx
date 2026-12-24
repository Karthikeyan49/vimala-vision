import { useEffect, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowRight, BadgeIndianRupee, Boxes, Factory, FileText, Handshake, HandCoins, Printer, Scissors, Store, Truck } from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { Facts, MiniTable } from "@/components/erp/RecordDrawer";
import { Panel } from "@/components/erp/Panel";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useFetch } from "@/hooks/useRecord";
import { formatDate, inr } from "@/lib/format";
import { qty, UOM_LONG } from "@/lib/units";
import { cn } from "@/lib/utils";

interface Agr { id: number; agreement_no: string; start_date: string; end_date: string; expected_strength: number; buffer_pct: number; sets_per_student: number; state: string; days_left: number; days_to_start: number; lines_count: number; notes: string | null }
interface Overview {
  school: { id: number; code: string; name: string; season: string; phone: string | null; address: string | null; contact_person: string | null; party_name: string | null; is_active: boolean };
  season: string;
  seasons: string[];
  agreement: { current: Agr | null; next: Agr | null; last: Agr | null; counts: Record<string, number>; expected_strength: number };
  orders: { counts: Record<string, number>; total: number; open: number; open_value: number; quantities: { uom: string; ordered: number; dispatched: number }[]; recent: { id: number; so_no: string; status: string; order_date: string; required_date: string; total: number; ordered: number; dispatched: number; late: boolean }[] };
  job_cards: { stages: Record<string, number>; open: number; overdue: number; planned: number; received: number; recent: { id: number; wo_no: string; status: string; current_stage: string | null; expected_return_date: string | null; unit_name: string; item_name: string; planned: number; good: number; overdue: boolean }[] };
  stock: { items: { item_id: number; name: string; sku: string; uom: string; item_type: string; warehouse: number; shop: number; stall: number; unit: number; other?: number; in_transit: number; total: number }[]; totals: { uom: string; warehouse: number; shop: number; stall: number; unit: number; in_transit: number; total: number }[] };
  deliveries: { status: Record<string, number>; check: Record<string, number>; barcode: Record<string, number>; awaiting_check: number; recent: { id: number; dispatch_no: string; status: string; check_status: string; barcode_status: string; dispatch_date: string | null; delivered_at: string | null; checked_by_name: string | null; from_name: string; qty: number; short_qty: number }[] };
  stalls: { days: { day: string; bills: number; net: number; cash: number; upi: number; advance: number }[]; totals: { bills: number; net: number; cash: number; upi: number; advance: number }; today: { bills: number; net: number } | null; events: { id: number; event_no: string; status: string; open_date: string; close_date: string | null; location_name: string }[] };
  students: { total: number; active: number; with_balance: number; deposits: number; applied: number; refunded: number; balance: number; strength?: { total: number; boys: number; girls: number; classes: number } | null };
  cutting: { orders: number; sets: number; metres: number; wastage_m: number; last_cut: string | null; wastage_pct: number | null };
  production_plans?: { rows: { id: number; plan_no: string; title: string | null; season: string; status: string; revision: number; cards: number; open_cards: number; pieces_planned: number; pieces_made: number }[]; hidden: boolean };
  financials?: { hidden: boolean; accounts?: boolean; costing?: boolean; invoiced?: number; credited?: number; counter_sales?: number; revenue?: number; receivable?: number; production_cost?: number; cost_of_sales?: number; qty_without_cost?: number; net_before_tax?: number; expenses?: number; cards_costed?: number; margin?: number };
}

const STAGES: [string, string][] = [["cutting", "Cutting"], ["stitching", "Stitching"], ["finishing", "Finishing"], ["qc", "QC"], ["packed", "Packed"], ["done", "Done"], ["none", "Not started"]];
const LAST_KEY = "rv_last_school";

/** A titled box of the page: a heading, a link to the screen that owns the figures, then the figures. */
function Section({ title, icon: Icon, to, linkLabel, children, className }: { title: string; icon: typeof Boxes; to?: string; linkLabel?: string; children: ReactNode; className?: string }) {
  return (
    <Panel title={title} icon={Icon} className={className}
      action={to && <Link to={to} className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">{linkLabel ?? "Open"} <ArrowRight className="h-3 w-3" /></Link>}>
      {children}
    </Panel>
  );
}

function Kpi({ label, value, hint, tone, to, icon: Icon }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "warn" | "bad" | "good"; to?: string; icon: typeof Boxes }) {
  const body = (
    <div className={cn("h-full rounded-xl border bg-card px-4 py-3 shadow-sm transition-colors", to && "hover:border-primary/50 hover:bg-muted/30")}>
      <div className="flex items-center gap-2 text-xs text-muted-foreground"><Icon className="h-3.5 w-3.5" />{label}</div>
      <p className={cn("mt-1 text-xl font-semibold tabular-nums", tone === "warn" && "text-warning", tone === "bad" && "text-destructive", tone === "good" && "text-success")}>{value}</p>
      {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
  return to ? <Link to={to} className="block">{body}</Link> : body;
}

function Bar({ value, max, tone = "primary" }: { value: number; max: number; tone?: "primary" | "good" | "warn" }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return <div className="h-1.5 w-full overflow-hidden rounded bg-muted"><div className={cn("h-full", tone === "good" ? "bg-success" : tone === "warn" ? "bg-warning" : "bg-primary")} style={{ width: `${pct}%` }} /></div>;
}

const countChips = (counts: Record<string, number>, order?: string[]) =>
  (order ?? Object.keys(counts)).filter((k) => counts[k]).map((k) => (
    <span key={k} className="inline-flex items-center gap-1"><StatusBadge value={k} /><strong className="tabular-nums">{counts[k]}</strong></span>
  ));

/** SC-01 School 360 — pick a school and see everything about it that is happening now, from one call. */
export default function School360() {
  const { schools } = useReference();
  const { can } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const schoolId = Number(params.get("school")) || null;
  const seasonParam = params.get("season") || null;

  // Without ?school= the last school looked at is opened again.
  useEffect(() => {
    if (schoolId) { try { localStorage.setItem(LAST_KEY, String(schoolId)); } catch { /* private mode */ } return; }
    let last = 0;
    try { last = Number(localStorage.getItem(LAST_KEY)) || 0; } catch { /* private mode */ }
    if (last && schools.some((s) => s.id === last)) setParams({ school: String(last) }, { replace: true });
  }, [schoolId, schools, setParams]);

  const pick = (v: string) => (v ? setParams({ school: v }) : setParams({}));
  const pickSeason = (v: string) => {
    if (!schoolId) return;
    setParams({ school: String(schoolId), season: v || "all" });
  };
  const { data, loading, error } = useFetch<Overview>(
    schoolId ? `/schools/${schoolId}/overview` : null,
    seasonParam ? { season: seasonParam } : undefined,
  );
  const o = data?.school.id === schoolId ? data : null;

  const options = schools.filter((s) => s.is_active || s.id === schoolId).map((s) => ({ value: s.id, label: `${s.name} · ${s.code}` }));
  const selectedSeason = seasonParam ?? o?.season ?? "";
  const seasonList = o?.seasons ?? [];
  const hasSelected = !selectedSeason || selectedSeason === "all" || seasonList.includes(selectedSeason);
  const seasonOptions = [
    { value: "all", label: "All seasons" },
    ...(!hasSelected ? [{ value: selectedSeason, label: selectedSeason }] : []),
    ...seasonList.map((s) => ({ value: s, label: s })),
  ];

  return (
    <Screen code="SC-01" title="School 360" description="Pick a school and see its complete dashboard — what is updated right now."
      actions={schoolId ? <>
        <Button variant="outline" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print</Button>
        {can("schools.manage") && <Button variant="outline" onClick={() => navigate(`/schools/agreements?school_id=${schoolId}`)}><Handshake className="h-4 w-4" /> Agreements</Button>}
      </> : undefined}>
      <div className="flex flex-wrap items-end gap-4 rounded-xl border bg-card p-4 shadow-sm">
        <Field label="School" className="w-full sm:w-96"><NativeSelect value={schoolId ?? ""} onChange={pick} options={options} placeholder="Search a school…" /></Field>
        {schoolId && (
          <Field label="Season" className="w-full sm:w-44">
            <NativeSelect value={selectedSeason} onChange={pickSeason} options={seasonOptions} disabled={!o && !error} placeholder={!o && !selectedSeason ? "Loading…" : undefined} />
          </Field>
        )}
        {o && (
          <div className="min-w-0 flex-1 text-sm">
            <p className="text-lg font-semibold">{o.school.name} <span className="font-mono text-xs font-normal text-muted-foreground">{o.school.code}</span></p>
            <p className="text-muted-foreground">{[o.season === "all" ? "All seasons" : `Season ${o.season}`, o.school.contact_person, o.school.phone, o.school.address].filter(Boolean).join(" · ")}</p>
          </div>
        )}
        {loading && <span className="text-xs text-muted-foreground">Updating…</span>}
      </div>

      {!schoolId && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">{schools.length} schools. Choose one above, or tap it here.</p>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {schools.filter((s) => s.is_active).map((s) => (
              <button key={s.id} type="button" onClick={() => pick(String(s.id))} className="cursor-pointer rounded-xl border bg-card px-4 py-3 text-left shadow-sm transition-colors hover:border-primary/50 hover:bg-muted/30">
                <span className="block font-medium">{s.name}</span><span className="text-xs text-muted-foreground">{s.code} · {s.season}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {schoolId && error && !loading && (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      )}
      {schoolId && !o && !error && <p className="py-12 text-center text-sm text-muted-foreground">Loading the school…</p>}

      {o && <Dashboard o={o} schoolId={schoolId!} />}
    </Screen>
  );
}

function Dashboard({ o, schoolId }: { o: Overview; schoolId: number }) {
  const cur = o.agreement.current ?? o.agreement.next ?? o.agreement.last;
  const pieces = o.stock.totals.filter((t) => t.uom !== "m");
  const orderQty = o.orders.quantities.reduce((s, q) => s + q.ordered, 0);
  const orderOut = o.orders.quantities.reduce((s, q) => s + q.dispatched, 0);
  const sid = `school_id=${schoolId}`;
  const isAll = o.season === "all";
  const strengthHref = `/schools/strength?school_id=${schoolId}&season=${encodeURIComponent(o.season)}`;
  const studentFacts: [string, ReactNode][] = [
    ["Students on file", o.students.total],
    ["Holding an advance", o.students.with_balance],
    ["Advance balance", <strong key="b">{inr(o.students.balance)}</strong>],
    ["Collected", inr(o.students.deposits)],
    ["Used at delivery", inr(o.students.applied)],
    ["Refunded", inr(o.students.refunded)],
    ...(!isAll ? [[
      "Season strength",
      <Link key="str" to={strengthHref} className="font-medium text-primary hover:underline">
        {o.students.strength && o.students.strength.total > 0
          ? `${o.students.strength.total.toLocaleString("en-IN")} (${o.students.strength.boys} boys · ${o.students.strength.girls} girls)`
          : "Not entered"}
      </Link>,
    ] as [string, ReactNode]] : []),
  ];
  return (
    <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
        <Kpi icon={Handshake} label="Agreement" to={`/schools/agreements?${sid}`}
          value={o.agreement.current ? `${o.agreement.current.days_left} days left` : o.agreement.next ? `Starts in ${o.agreement.next.days_to_start} d` : o.agreement.last ? "Ended" : "None"}
          tone={o.agreement.current ? (o.agreement.current.days_left < 60 ? "warn" : "good") : "bad"}
          hint={cur ? `${cur.agreement_no} · ${cur.expected_strength.toLocaleString("en-IN")} students` : "No agreement yet"} />
        <Kpi icon={FileText} label="Open orders" to={`/sales/orders?q=${encodeURIComponent(o.school.name)}`} value={o.orders.open} hint={`${o.orders.total} in all · ${inr(o.orders.open_value, 0)} open`} />
        <Kpi icon={Factory} label="Work cards open" to={`/production/work-orders?${sid}`} value={o.job_cards.open} tone={o.job_cards.overdue ? "bad" : undefined} hint={o.job_cards.overdue ? `${o.job_cards.overdue} past the expected return` : "none overdue"} />
        <Kpi icon={Boxes} label="Uniforms in stock" to={`/inventory/stock?${sid}`} value={pieces.length ? pieces.map((t) => qty(t.total, t.uom)).join(" · ") : "—"} hint="warehouse, shops, stalls, units" />
        <Kpi icon={Truck} label="Deliveries to check" to={`/sales/dispatch?${sid}`} value={o.deliveries.awaiting_check} tone={o.deliveries.awaiting_check ? "warn" : undefined} hint={`${o.deliveries.recent.length ? o.deliveries.status.delivered ?? 0 : 0} delivered`} />
        <Kpi icon={Store} label={isAll ? "Stall sales, 30 days" : "Stall sales"} to={`/schools/stalls?${sid}`} value={inr(o.stalls.totals.net, 0)} hint={`${o.stalls.totals.bills} bills${o.stalls.today ? ` · today ${inr(o.stalls.today.net, 0)}` : ""}`} />
        <Kpi icon={HandCoins} label="Advances held" to={`/sales/advances?${sid}`} value={inr(o.students.balance, 0)} hint={`${o.students.with_balance} of ${o.students.total} students`} />
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        {o.production_plans && !o.production_plans.hidden && (
          <Section title="School Job Cards" icon={Factory} to={`/production/plans?${sid}`} linkLabel="All School Job Cards">
            <MiniTable rows={o.production_plans.rows} empty="No School Job Card for this school yet" columns={[
              { label: "School Job Card", render: (r) => <Link className="font-medium text-primary hover:underline" to={`/production/plans/${r.id}`}>{r.plan_no}{r.revision ? ` rev ${r.revision}` : ""}</Link> },
              { label: "Season", render: (r) => r.season }, { label: "Status", render: (r) => <StatusBadge value={r.status} /> },
              { label: "Work cards", align: "right", render: (r) => `${r.open_cards} open of ${r.cards}` },
              { label: "Made / planned", align: "right", render: (r) => `${r.pieces_made} / ${r.pieces_planned}` },
            ]} />
          </Section>
        )}

        {o.financials && !o.financials.hidden && (
          <Section title="Money — this school" icon={BadgeIndianRupee} to={`/accounts/invoices?${sid}`} linkLabel="Invoices">
            <Facts cols={3} items={[
              ...(o.financials.accounts ? [["Invoiced", inr(o.financials.invoiced ?? 0)], ["Credited back", inr(o.financials.credited ?? 0)], ["Counter and stall sales", inr(o.financials.counter_sales ?? 0)],
                ["Revenue (net of returns)", <strong key="rev">{inr(o.financials.revenue ?? 0)}</strong>], ["Still owed by the school", <strong key="due" className={(o.financials.receivable ?? 0) > 0 ? "text-warning" : ""}>{inr(o.financials.receivable ?? 0)}</strong>]] as [string, ReactNode][] : []),
              ...(o.financials.costing ? [["Cost of pieces sold", inr(o.financials.cost_of_sales ?? 0)], ...((o.financials.qty_without_cost ?? 0) > 0 ? [["Sold without a known cost", `${o.financials.qty_without_cost} pcs: the margin is too high until a cost is set`]] : []), ["Spent on making (this season's cards)", inr(o.financials.production_cost ?? 0)]] as [string, ReactNode][] : []),
              ...(o.financials.accounts ? [["Expenses for the school", inr(o.financials.expenses ?? 0)]] as [string, ReactNode][] : []),
              ...(o.financials.accounts && o.financials.costing ? [["Margin (before GST)", <strong key="m" className={(o.financials.margin ?? 0) < 0 ? "text-destructive" : "text-success"}>{inr(o.financials.margin ?? 0)}</strong>]] as [string, ReactNode][] : []),
            ]} />
            <p className="text-xs text-muted-foreground">For {isAll ? "all seasons" : `season ${o.season}`}. Production cost is the actual cost of the school's Work Cards started in that period{o.financials.cards_costed ? ` (${o.financials.cards_costed} cards)` : ""}.</p>
          </Section>
        )}

        <Section title="Agreement" icon={Handshake} to={cur ? `/schools/agreements/${cur.id}` : `/schools/agreements?${sid}`} linkLabel={cur ? "Pre-season plan" : "Make an agreement"}>
          {cur ? (
            <>
              <div className="flex items-center gap-2"><strong>{cur.agreement_no}</strong><StatusBadge value={cur.state} /></div>
              <Facts cols={3} items={[["Period", `${formatDate(cur.start_date)} – ${formatDate(cur.end_date)}`], ["Students", cur.expected_strength.toLocaleString("en-IN")], ["Buffer", `${cur.buffer_pct}% · ${cur.sets_per_student} set each`],
                ["Items", cur.lines_count], ["Days left", cur.state === "active" ? cur.days_left : cur.state === "upcoming" ? `starts in ${cur.days_to_start}` : "—"], ["Planned students", Math.ceil(cur.expected_strength * (1 + cur.buffer_pct / 100)).toLocaleString("en-IN")]]} />
              {cur.state === "active" && cur.days_left < 90 && <p className="flex items-center gap-1.5 rounded border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning"><AlertTriangle className="h-3.5 w-3.5" /> Ends in {cur.days_left} days — renew it so next season's production can start the day this one ends.</p>}
              {o.agreement.next && o.agreement.next.id !== cur.id && <p className="text-xs text-muted-foreground">Next: {o.agreement.next.agreement_no} from {formatDate(o.agreement.next.start_date)}.</p>}
            </>
          ) : <p className="text-sm text-muted-foreground">No agreement for this school. Agreements run from 3 months to 5 years and let production start before the season.</p>}
        </Section>

        <Section title="Sales orders" icon={FileText} to={`/sales/orders?q=${encodeURIComponent(o.school.name)}`} linkLabel="All orders">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">{countChips(o.orders.counts, ["draft", "confirmed", "to_produce", "ready", "part_dispatched", "dispatched", "delivered", "cancelled"]) || <span className="text-muted-foreground">No orders yet</span>}</div>
          {o.orders.quantities.map((q) => (
            <div key={q.uom} className="space-y-1">
              <div className="flex justify-between text-xs"><span>{UOM_LONG[q.uom] ?? q.uom} ordered vs sent</span><span className="tabular-nums">{qty(q.dispatched, q.uom)} of {qty(q.ordered, q.uom)}</span></div>
              <Bar value={q.dispatched} max={q.ordered} tone="good" />
            </div>
          ))}
          {orderQty > 0 && orderOut === 0 && <p className="text-xs text-muted-foreground">Nothing dispatched yet.</p>}
          <MiniTable rows={o.orders.recent} empty="No orders" columns={[
            { label: "Order", render: (r) => <Link className="font-medium text-primary hover:underline" to={`/sales/orders/${r.id}`}>{r.so_no}</Link> },
            { label: "Status", render: (r) => <StatusBadge value={r.status} /> },
            { label: "Required", render: (r) => <span className={r.late ? "font-semibold text-destructive" : ""}>{formatDate(r.required_date)}</span> },
            { label: "Sent / ordered", align: "right", render: (r) => `${r.dispatched} / ${r.ordered}` },
            { label: "Value", align: "right", render: (r) => inr(r.total, 0) },
          ]} />
        </Section>

        <Section title="Work cards" icon={Factory} to={`/production/work-orders?${sid}`} linkLabel="Work cards">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">{STAGES.filter(([k]) => o.job_cards.stages[k]).map(([k, label]) => (
            <span key={k} className="inline-flex items-center gap-1"><StatusBadge value={k === "none" ? "planned" : k} label={label} /><strong className="tabular-nums">{o.job_cards.stages[k]}</strong></span>
          )) || null}</div>
          {o.job_cards.planned > 0 && (
            <div className="space-y-1"><div className="flex justify-between text-xs"><span>Pieces received back from units</span><span className="tabular-nums">{o.job_cards.received} of {o.job_cards.planned}</span></div><Bar value={o.job_cards.received} max={o.job_cards.planned} /></div>
          )}
          {o.job_cards.overdue > 0 && <p className="flex items-center gap-1.5 text-xs font-medium text-destructive"><AlertTriangle className="h-3.5 w-3.5" /> {o.job_cards.overdue} work card{o.job_cards.overdue === 1 ? "" : "s"} past the expected return date</p>}
          <MiniTable rows={o.job_cards.recent} empty="No work cards for this school" columns={[
            { label: "Work card", render: (r) => <Link className="font-medium text-primary hover:underline" to={`/production/work-orders/${r.id}`}>{r.wo_no}</Link> },
            { label: "Item / unit", render: (r) => <span>{r.item_name}<span className="block text-xs text-muted-foreground">{r.unit_name}</span></span> },
            { label: "Stage", render: (r) => (r.current_stage ? <StatusBadge value={r.current_stage} /> : <StatusBadge value={r.status} />) },
            { label: "Back by", render: (r) => <span className={r.overdue ? "font-semibold text-destructive" : ""}>{formatDate(r.expected_return_date)}</span> },
            { label: "Pcs", align: "right", render: (r) => `${r.good} / ${r.planned}` },
          ]} />
        </Section>

        <Section title={isAll ? "Stock of this school's items" : "Stock now"} icon={Boxes} to={`/inventory/stock?tab=location&${sid}`} linkLabel="By location">
          <MiniTable rows={o.stock.items} empty="This school has no stocked items yet" columns={[
            { label: "Item", render: (r) => <span>{r.name}<span className="block font-mono text-xs text-muted-foreground">{r.sku}</span></span> },
            { label: "Warehouse", align: "right", render: (r) => qty(r.warehouse, r.uom) },
            { label: "Shops", align: "right", render: (r) => qty(r.shop, r.uom) },
            { label: "Stalls", align: "right", render: (r) => qty(r.stall, r.uom) },
            { label: "Units", align: "right", render: (r) => (r.unit ? <span className="text-foreground">{qty(r.unit, r.uom)}</span> : "—") },
            { label: "School / other", align: "right", render: (r) => (r.other ? qty(r.other, r.uom) : "—") },
            { label: "Total", align: "right", render: (r) => <strong>{qty(r.total, r.uom)}</strong> },
          ]} />
          {o.stock.totals.map((t) => (
            <p key={t.uom} className="text-xs text-muted-foreground"><strong className="text-foreground">{UOM_LONG[t.uom] ?? t.uom}</strong> — warehouse {qty(t.warehouse, t.uom)}, shops {qty(t.shop, t.uom)}, stalls {qty(t.stall, t.uom)}, units {qty(t.unit, t.uom)}{t.in_transit ? `, on the way ${qty(t.in_transit, t.uom)}` : ""}</p>
          ))}
        </Section>

        <Section title="Deliveries to the school" icon={Truck} to={`/sales/dispatch?${sid}`} linkLabel="Dispatch">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {countChips(o.deliveries.status, ["packed", "in_transit", "delivered"]) }
            {countChips(o.deliveries.check, ["not_checked", "checked", "short"])}
            {countChips(o.deliveries.barcode, ["to_barcode"])}
            
          </div>
          <MiniTable rows={o.deliveries.recent} empty="No deliveries to this school yet" columns={[
            { label: "Delivery", render: (r) => <Link className="font-medium text-primary hover:underline" to={`/sales/dispatch/${r.id}`}>{r.dispatch_no}</Link> },
            { label: "From", render: (r) => r.from_name },
            { label: "Status", render: (r) => <StatusBadge value={r.status} /> },
            { label: "School check", render: (r) => <span><StatusBadge value={r.check_status} />{r.checked_by_name && <span className="block text-xs text-muted-foreground">by {r.checked_by_name}</span>}</span> },
            { label: "Barcodes", render: (r) => <StatusBadge value={r.barcode_status} /> },
            { label: "Qty", align: "right", render: (r) => <span>{r.qty}{r.short_qty ? <span className="block text-xs text-destructive">{r.short_qty} short</span> : null}</span> },
          ]} />
        </Section>

        <Section title={isAll ? "Stall & counter sales (30 days)" : "Stall & counter sales"} icon={Store} to={`/schools/stalls?${sid}`} linkLabel="Stalls">
          {o.stalls.events.length > 0 && (
            <div className="flex flex-wrap gap-2 text-xs">{o.stalls.events.map((e) => (
              <Link key={e.id} to={`/schools/stalls/${e.id}`} className="inline-flex items-center gap-1.5 rounded border bg-muted/30 px-2 py-1 hover:border-primary/50"><StatusBadge value={e.status} />{e.location_name}</Link>
            ))}</div>
          )}
          <MiniTable rows={o.stalls.days.slice(0, 8)} empty="No bills yet at this school's stalls" columns={[
            { label: "Day", render: (r) => formatDate(r.day) }, { label: "Bills", align: "right", render: (r) => r.bills },
            { label: "Cash", align: "right", render: (r) => inr(r.cash, 0) }, { label: "UPI", align: "right", render: (r) => inr(r.upi, 0) },
            { label: "Advance", align: "right", render: (r) => (r.advance ? inr(r.advance, 0) : "—") }, { label: "Total", align: "right", render: (r) => <strong>{inr(r.net, 0)}</strong> },
          ]} />
          {o.stalls.totals.bills > 0 && <p className="text-xs text-muted-foreground">{isAll ? "30 days" : `Season ${o.season}`}: {o.stalls.totals.bills} bills · cash {inr(o.stalls.totals.cash, 0)} · UPI {inr(o.stalls.totals.upi, 0)}{o.stalls.totals.advance ? ` · advance ${inr(o.stalls.totals.advance, 0)}` : ""}</p>}
        </Section>

        <Section title="Students and advances" icon={BadgeIndianRupee} to={`/sales/advances?${sid}`} linkLabel="Advances">
          <Facts cols={3} items={studentFacts} />
        </Section>

        <Section title="Cut pieces" icon={Scissors} to={`/production/cutting?${sid}`} linkLabel="Cutting">
          {o.cutting.orders ? (
            <Facts cols={3} items={[["Cut orders", o.cutting.orders], ["Sets cut", qty(o.cutting.sets, "set")], ["Fabric cut", qty(o.cutting.metres, "m")],
              ["Wastage", <span key="w" className={o.cutting.wastage_pct !== null && o.cutting.wastage_pct > 8 ? "font-semibold text-destructive" : ""}>{qty(o.cutting.wastage_m, "m")}{o.cutting.wastage_pct !== null ? ` (${o.cutting.wastage_pct}%)` : ""}</span>], ["Last cut", formatDate(o.cutting.last_cut)]]} />
          ) : <p className="text-sm text-muted-foreground">Nothing cut for this school yet.</p>}
        </Section>
      </div>
    </>
  );
}
