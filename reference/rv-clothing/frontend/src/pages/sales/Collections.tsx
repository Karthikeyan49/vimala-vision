import { useEffect, useState, type ReactNode } from "react";
import { confirmAction } from "@/lib/confirm";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { BellRing, CalendarClock, CheckCheck, FileText, HandCoins, MapPin, PackageCheck, Phone, PhoneCall, Plus, Printer, RotateCcw, Scissors, Send } from "lucide-react";
import { toast } from "sonner";
import { FigureRow, Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { Pipeline } from "@/components/erp/Pipeline";
import { Checks, DrawerSection, Facts, RecordDrawer } from "@/components/erp/RecordDrawer";
import { PartyPicker, StaffSelect } from "@/components/erp/Pickers";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { MoreFilters } from "@/components/raymond/ListFilters";
import { SearchInput } from "@/components/SearchInput";
import { PaginationBar } from "@/components/PaginationBar";
import { RowActionsMenu } from "@/components/RowActionsMenu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { MiniTable } from "@/components/erp/MiniTable";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { ChoiceChips, DateInput, DateTimeInput, MoneyInput, NumberStepper, SwitchRow } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { addDaysIso, formatDate, formatDateTime, inr, todayIso } from "@/lib/format";
import { openPrintPreview } from "@/lib/printPreview";
import { statusLabel } from "@/lib/status";
import { byUnit, qty } from "@/lib/units";
import { HandoverPayments, handoverPayError, handoverPaySum, type HandoverPayRow } from "./HandoverPayments";

interface DeskRow {
  id: number; so_no: string; status: string; order_date: string; required_date: string; collect_from: string | null; total: number; customer_name: string; phone: string | null;
  student_name: string | null; dhobi_no: string | null; school_name: string | null; ordered: number; handed: number; at_point: number; received: number; balance: number;
  is_ready: boolean; informed: boolean; last_contact: string | null; collect_location_name: string | null;
}
interface DeskLine { id: number; variant_id: number; item_name: string; size: string | null; uom: string; qty: number; dispatched_qty: number; open_qty: number; here_qty: number | null; at_point_qty: number; dhobi_mark?: string; dhobi_stitch: boolean; stitch_checked: number }
interface Attempt { id: number; channel: string; result: string; prefers: string | null; note: string | null; next_call_at: string | null; phone: string | null; by_name: string | null; created_at: string }
interface StitchJob {
  id: number; job_no: string; method: string; worker_type: string; status: string; dhobi_no: string; instruction: string;
  qty: number; label: string; item_name: string; uom: string; student_name: string | null; class_name: string | null;
  school_name: string | null; so_no: string | null; bill_no: string | null; location_name: string;
  stitched_by_name: string | null; checked_by_name: string | null;
  outside_party_id: number | null; outside_party_name: string | null; batch_no: string | null; bill_id?: number | null;
  sent_qty: number | null; sent_at: string | null; sent_by_name: string | null; expected_back: string | null;
  returned_qty: number; returned_at: string | null; rate: number | null; cost: number | null; overdue: boolean;
  created_at: string; cancel_reason: string | null;
}
interface Desk {
  id: number; so_no: string; status: string; customer_name: string; customer_mobile: string | null; school_name: string | null; order_date: string; required_date: string; collect_from: string | null;
  collect_location_name: string | null; origin_location_name: string | null; location_name: string; desk_location_id: number | null; total: number; lines: DeskLine[];
  student: { id: number; name: string; phone: string | null; dhobi_no: string | null; class_name: string | null } | null;
  money: { total: number; advance: number; paid: number; received: number; balance: number; by_location: { location_name: string; kind: string; amount: number }[] };
  payments: { id: number; receipt_no: string; kind: string; method: string; amount: number; location_name: string; by_name: string | null; created_at: string }[];
  handovers: { id: number; dispatch_no: string; status: string; handover: boolean; delivered_at: string | null; location_name: string; items: string | null; unpaid_allowed: number | null; unpaid_reason: string | null }[];
  attempts: Attempt[]; stitch_jobs: StitchJob[];
}

const RESULT: Record<string, string> = { answered: "Answered", no_answer: "No answer", wrong_number: "Wrong number", call_back: "Call back", message_sent: "Message sent" };

/** SL-12 Collection desk hosted inside SL-03 Dispatch & Collections (developer brief v2 D1–D3). */
export function CollectionsScreen({ topTabs }: { topTabs?: ReactNode }) {
  const { can } = useAuth();
  const { stockLocations } = useReference();
  const [searchParams] = useSearchParams();
  const desks = stockLocations.filter((l) => ["shop", "stall", "school", "warehouse"].includes(l.type));
  const list = useServerList<DeskRow, { counts: Record<string, number> }>(listFetcher("/collections"), { defaultSort: "from", filterKeys: ["tab", "location_id"], scope: false, tabKeys: ["tab"], defaultFilters: { tab: "ready" } });
  const navigate = useNavigate();
  const [view, setView] = useState<"orders" | "stitching">(() => (searchParams.get("tab") === "stitching" ? "stitching" : "orders"));
  const loc = Number(list.filters.location_id || searchParams.get("loc")) || null;
  useEffect(() => {
    if (list.filters.location_id) return;
    const urlLoc = searchParams.get("loc");
    if (urlLoc && desks.some((l) => String(l.id) === urlLoc)) { list.setFilter("location_id", urlLoc); return; }
    if (desks.length) list.setFilter("location_id", String((desks.find((l) => l.type === "shop") ?? desks[0]).id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desks.length]);
  const c = list.summary?.counts ?? {};
  const locationFilter = <NativeSelect aria-label="Collection location" value={list.filters.location_id ?? ""} onChange={(v) => list.setFilter("location_id", v)}
    placeholder="Choose a location" options={desks.map((l) => ({ value: String(l.id), label: l.name }))} />;
  const columns: Column<DeskRow>[] = [
    { key: "so", label: "Order", sortKey: "so", render: (r) => <div data-list-cell=""><p><strong>{r.so_no}</strong><small>{formatDate(r.order_date)}</small></p></div> },
    { key: "who", label: "For", sortKey: "customer", render: (r) => <span>{r.student_name ?? r.customer_name}<span className="block text-xs text-muted-foreground">{[r.school_name, r.dhobi_no ? `dhobi ${r.dhobi_no}` : null, r.phone].filter(Boolean).join(" · ")}</span></span> },
    { key: "from", label: "Collect from", sortKey: "from", render: (r) => (r.collect_from ? formatDate(r.collect_from) : "—") },
    { key: "pcs", label: "Handed / ordered", align: "right", render: (r) => <span className="tabular-nums">{r.handed} / {r.ordered}{r.at_point > 0 && <span className="block text-xs text-muted-foreground">{r.at_point} at the point</span>}</span> },
    { key: "bal", label: "Balance", align: "right", render: (r) => (r.balance > 0 ? <strong className="tabular-nums text-warning">{inr(r.balance)}</strong> : <StatusBadge value="paid" />) },
    { key: "told", label: "Told", render: (r) => (r.informed ? <span className="text-xs text-success">Informed</span> : r.last_contact ? <span className="text-xs text-warning">Tried {formatDate(r.last_contact)}</span> : <span className="text-xs text-muted-foreground">Not yet</span>) },
    { key: "status", label: "Status", render: (r) => <StatusBadge value={r.status} /> },
  ];
  return (
    <Screen code="SL-03" title="Dispatch & Collections" description="Orders and hostel bookings collected at this counter: find by order, phone, student or dhobi number; manage dhobi marking and hand over item by item."
      actions={can(["pos.use", "sales.manage"]) && <Button size="sm" onClick={() => navigate(`/sales/collections/book${loc ? `?loc=${loc}` : ""}`)}><Plus className="h-4 w-4" /> Book hostel items</Button>}>
      {topTabs}
      <FigureRow items={[{ label: "Ready to collect", value: c.ready ?? 0 }, { label: "Ready — not informed", value: c.uninformed ?? 0, tone: (c.uninformed ?? 0) > 0 ? "warn" : undefined }, { label: "Coming", value: c.upcoming ?? 0 }]} />
      <div>
        <ListTabs ariaLabel="Collections" value={view === "stitching" ? "stitching" : list.filters.tab ?? "ready"} onValueChange={(v) => { if (v === "stitching") setView("stitching"); else { setView("orders"); list.setFilter("tab", v); } }}
          tabs={[{ value: "ready", label: "Ready", count: c.ready }, { value: "uninformed", label: "Not informed", count: c.uninformed }, { value: "upcoming", label: "Coming", count: c.upcoming },
            { value: "any", label: "All", count: c.all }, { value: "stitching", label: "Dhobi marking" }]} />
        {view === "stitching" ? <StitchList loc={loc} locationFilter={locationFilter} />
          : <ListShell list={list} columns={columns} searchPlaceholder="Order, mobile, student or dhobi no…" rowHref={(r) => `/sales/collections/${r.id}${loc ? `?loc=${loc}` : ""}`} rowLabel={(r) => r.so_no} mainFilter={locationFilter} itemLabel="orders" />}
      </div>
      <Checks items={["The sale counts where it is handed over; the money counts where each payment was received.", "Pieces already handed over cannot be handed over again.",
        "A balance unpaid stops the handover unless a supervisor allows it with a reason.", "Dhobi-marked pieces go only once the marking is returned and checked."]} />
    </Screen>
  );
}

/** Legacy `/sales/collections` URL: forwards into SL-03 Dispatch & Collections → Collection desk. */
export default function Collections() {
  const [params] = useSearchParams();
  const openId = params.get("open");
  if (openId && /^[1-9]\d*$/.test(openId)) {
    const loc = params.get("loc") ?? params.get("location_id");
    return <Navigate to={`/sales/collections/${openId}${loc ? `?loc=${loc}` : ""}`} replace />;
  }
  const next = new URLSearchParams(params);
  next.set("view", "collections");
  return <Navigate to={`/sales/dispatch?${next.toString()}`} replace />;
}

export function DeskDrawer({ id, loc, onClose, onChanged }: { id: number | null; loc?: number | null; onClose: () => void; onChanged?: () => void }) {
  const { can } = useAuth();
  const d = useFetch<Desk>(id ? `/collections/${id}` : null, { location_id: loc ?? undefined });
  const [dialog, setDialog] = useState<"pay" | "hand" | "call" | null>(null);
  const o = d.data;
  const activeLoc = loc ?? o?.desk_location_id ?? null;
  const refresh = () => { void d.reload(); onChanged?.(); };
  const act = async (path: string, body: object = {}) => {
    if (!(await confirmAction({ title: path.endsWith("/notify") ? "Send the ready message?" : "Queue this order for marking?", body: path.endsWith("/notify") ? "A ready-for-collection message will be sent to this customer." : "Marking work will be created for this order at the selected location.", confirmLabel: path.endsWith("/notify") ? "Send message" : "Queue marking" }))) return;
    try { const r = await api.post(path, body, { idempotencyKey: newIdempotencyKey() }); toast.success(r.message ?? "Done"); refresh(); }
    catch (e) { toast.error(errorMessage(e)); }
  };
  const live = !!o && !["delivered", "dispatched", "cancelled"].includes(o.status);
  const needsStitch = !!o && o.lines.some((l) => l.dhobi_stitch || (l.dhobi_mark && l.dhobi_mark !== "none")) && !o.stitch_jobs.some((j) => j.status !== "cancelled");
  const needsPayment = Boolean(o && o.money.balance > 0);
  // Sent to the point for this order, or on the shelf there already: either way it can be handed over.
  const goodsHere = !!o && o.lines.every((line) => line.open_qty <= Math.max(line.at_point_qty, line.here_qty ?? 0));
  // The student's own advance pays part of an order without a receipt of its own.
  const fromHeld = o ? Math.max(0, o.money.received - o.money.by_location.reduce((n, m) => n + m.amount, 0)) : 0;
  const canQueueMarking = needsStitch && can(["pos.use", "sales.manage", "sales.dispatch"]);
  const nextAction = !live ? null : canQueueMarking ? "mark" : needsPayment ? "pay" : "hand";
  const hand = <Button size="sm" variant={nextAction === "hand" ? "default" : "outline"} onClick={() => setDialog("hand")}><PackageCheck className="h-4 w-4" /> Hand over</Button>;
  const pay = <Button size="sm" variant={nextAction === "pay" ? "default" : "outline"} onClick={() => setDialog("pay")}><HandCoins className="h-4 w-4" /> Take payment</Button>;
  return (
    <RecordDrawer open={!!id} onOpenChange={(v) => !v && onClose()} loading={d.loading} error={d.error} wide title={o?.so_no ?? "Order"} badge={o && <StatusBadge value={o.status} />}
      figures={o ? [
        { label: "Order total", value: inr(o.money.total) },
        { label: "Received", value: inr(o.money.received), sub: `${inr(o.money.advance)} advance` },
        { label: "Balance", value: inr(o.money.balance), tone: needsPayment ? "warn" : "good" },
        { label: "Still to collect", value: byUnit(o.lines, (line) => line.open_qty, (line) => line.uom) },
      ] : undefined}
      next={o && live && <NextStepBanner step={{
        title: nextAction === "mark" ? "Send items for marking" : nextAction === "pay" ? "Collect the balance" : "Hand over the items",
        detail: "", action: nextAction,
      }} action={nextAction === "mark" ? <Button size="sm" onClick={() => void act(`/stitch-jobs/from-order/${o.id}`, { location_id: activeLoc })}><Scissors className="h-4 w-4" /> Queue marking</Button>
        : nextAction === "pay" ? pay : hand} />}
      subtitle={o && `${o.student?.name ?? o.customer_name}${o.school_name ? ` · ${o.school_name}` : ""}${o.student?.dhobi_no ? ` · dhobi ${o.student.dhobi_no}` : ""}`}
      facts={o ? [
        { label: "Order", icon: FileText, value: o.so_no, href: can("sales.view") ? `/sales/orders/${o.id}` : undefined },
        ...(o.student?.phone ?? o.customer_mobile ? [{ label: "Mobile", icon: Phone, value: o.student?.phone ?? o.customer_mobile, href: `tel:${o.student?.phone ?? o.customer_mobile}` }] : []),
        ...(o.collect_location_name ? [{ label: "Collect at", icon: MapPin, value: o.collect_location_name }] : []),
        ...(o.collect_from ? [{ label: "Collect from", icon: CalendarClock, value: formatDate(o.collect_from) }] : []),
      ] : undefined}
      actions={o && <>
        {live && <>
          {nextAction !== "hand" && hand}
          {needsPayment && nextAction !== "pay" && pay}
          <Button size="sm" variant="outline" onClick={() => void act(`/collections/${o.id}/notify`)}><BellRing className="h-4 w-4" /> Ready message</Button>
          <Button size="sm" variant="outline" onClick={() => setDialog("call")}><PhoneCall className="h-4 w-4" /> Log a call</Button>
        </>}
        {(o.student || o.stitch_jobs.length > 0) && <Button size="sm" variant="outline" onClick={() => openPrintPreview(`/print/hostel-bookings/${o.id}`, `Hostel slip ${o.so_no}`)}><Printer className="h-4 w-4" /> Hostel slip</Button>}
      </>}>
      {o && <>
        <Facts cols={4} items={[
          ["Customer", o.student ? o.customer_name : null],
          ["Student", o.student ? (can("students.view") ? <Link className="text-primary hover:underline" to={`/sales/students/${o.student.id}`}>{o.student.name}</Link> : o.student.name) : null],
          ["Class", o.student?.class_name],
          ["Booked at", o.origin_location_name ?? o.location_name], ["Needed by", formatDate(o.required_date)],
        ]} />
        <Pipeline title="Collection progress" label="Collection progress" steps={[
          { key: "booked", title: "Booked", state: "done", detail: formatDate(o.order_date) },
          { key: "ready", title: "At collection point", state: goodsHere ? "done" : live && !o.handovers.length ? "current" : "todo" },
          { key: "paid", title: "Paid", state: !needsPayment ? "done" : nextAction === "pay" ? "current" : "todo" },
          { key: "handed", title: "Handed over", state: o.status === "cancelled" ? "stopped" : !live ? "done" : nextAction === "hand" && goodsHere ? "current" : "todo" },
        ]} />
        {(o.money.by_location.length > 0 || fromHeld > 0.5) && <DrawerSection title="Payments by location" aside>
          <ul className="space-y-2 text-sm">{o.money.by_location.map((m, i) => <li key={i}>{m.kind === "advance" ? "Advance" : "Paid"} at {m.location_name} <strong className="tabular-nums">{inr(m.amount)}</strong></li>)}
            {fromHeld > 0.5 && <li>From the advance already held <strong className="tabular-nums">{inr(fromHeld)}</strong></li>}</ul>
        </DrawerSection>}
        <DrawerSection title="What is left to hand over">
          <MiniTable rows={o.lines} columns={[
            { label: "Item", render: (l) => <span>{l.item_name}{l.size ? ` · ${l.size}` : ""}{(l.dhobi_stitch || (l.dhobi_mark && l.dhobi_mark !== "none")) && <span className={`block text-xs ${l.stitch_checked >= l.qty ? "text-success" : "text-warning"}`}>{l.dhobi_mark && l.dhobi_mark !== "none" ? statusLabel(l.dhobi_mark) : "dhobi mark"}: {l.stitch_checked} of {l.qty} checked</span>}</span> },
            { label: "Ordered", align: "right", render: (l) => qty(l.qty, l.uom) }, { label: "Handed over", align: "right", render: (l) => qty(l.dispatched_qty, l.uom) },
            { label: "Left", align: "right", render: (l) => <strong>{qty(l.open_qty, l.uom)}</strong> }, { label: "Here", align: "right", render: (l) => (l.here_qty === null ? "—" : qty(l.here_qty, l.uom)) },
          ]} />
        </DrawerSection>
        {!!o.handovers.length && <DrawerSection title="Handed over"><MiniTable rows={o.handovers} defaultSort={null} defaultDir="desc" columns={[
          { label: "When", sortKey: "delivered_at", sortValue: (h) => h.delivered_at, render: (h) => (h.delivered_at ? formatDateTime(h.delivered_at) : "—") }, { label: "Where", render: (h) => h.location_name }, { label: "What", render: (h) => <span className="text-xs">{h.items}</span> },
          { label: "Dispatch", render: (h) => <span className="space-y-0.5">{can("sales.view") ? <Link className="font-mono text-xs text-primary hover:underline" to={`/sales/dispatch/${h.id}`}>{h.dispatch_no}</Link> : <span className="font-mono text-xs">{h.dispatch_no}</span>}{h.unpaid_allowed ? <span className="block text-xs text-warning">{inr(h.unpaid_allowed)} unpaid: {h.unpaid_reason}</span> : null}</span> },
          { label: "", align: "right", render: (h) => h.handover ? <Button type="button" size="sm" variant="outline" onClick={() => openPrintPreview(`/print/collections/${h.id}`, `Receipt ${h.dispatch_no}`)}><Printer className="h-4 w-4" /> Receipt</Button> : null },
        ]} /></DrawerSection>}
        {!!o.payments.length && <DrawerSection title="Money received"><MiniTable rows={o.payments} defaultSort={null} defaultDir="desc" columns={[
          { label: "Receipt", render: (p) => <span className="font-mono text-xs">{p.receipt_no}</span> }, { label: "When", sortKey: "created_at", sortValue: (p) => p.created_at, render: (p) => formatDateTime(p.created_at) }, { label: "Where", render: (p) => p.location_name },
          { label: "Mode", render: (p) => p.method.toUpperCase() }, { label: "Amount", align: "right", sortKey: "amount", sortValue: (p) => p.amount, render: (p) => inr(p.amount) }, { label: "By", render: (p) => p.by_name ?? "—" },
        ]} /></DrawerSection>}
        {!!o.stitch_jobs.length && <DrawerSection title="Dhobi marking"><StitchTable rows={o.stitch_jobs} onChanged={refresh} /></DrawerSection>}
        <DrawerSection title="Calls and messages" aside>
          <MiniTable rows={o.attempts} defaultSort={null} defaultDir="desc" empty="Not contacted yet" columns={[
            { label: "When", sortKey: "created_at", sortValue: (a) => a.created_at, render: (a) => formatDateTime(a.created_at) }, { label: "How", render: (a) => a.channel }, { label: "Result", render: (a) => RESULT[a.result] ?? a.result },
            { label: "Note", render: (a) => <span className="text-xs">{[a.note, a.prefers ? `prefers the ${a.prefers}` : null, a.next_call_at ? `call again ${formatDateTime(a.next_call_at)}` : null].filter(Boolean).join(" · ")}</span> },
            { label: "By", render: (a) => a.by_name ?? "—" },
          ]} />
        </DrawerSection>
      </>}
      {dialog === "pay" && o && <PayDialog desk={o} loc={activeLoc} onClose={() => setDialog(null)} onDone={() => { setDialog(null); refresh(); }} />}
      {dialog === "hand" && o && <HandoverDialog desk={o} loc={activeLoc} onClose={() => setDialog(null)} onDone={() => { setDialog(null); refresh(); }} />}
      {dialog === "call" && o && <CallDialog soId={o.id} phone={o.student?.phone ?? o.customer_mobile} onClose={() => setDialog(null)} onDone={() => { setDialog(null); refresh(); }} />}
    </RecordDrawer>
  );
}

const METHODS = [{ value: "cash", label: "Cash" }, { value: "upi", label: "UPI" }, { value: "card", label: "Card" }, { value: "bank", label: "Bank" }];

function PayDialog({ desk, loc, onClose, onDone }: { desk: Desk; loc: number | null; onClose: () => void; onDone: () => void }) {
  const [method, setMethod] = useState("cash");
  const [amount, setAmount] = useState(String(desk.money.balance));
  const [ref, setRef] = useState("");
  return (
    <FormDialog open onOpenChange={(v) => !v && onClose()} title={`Take payment — ${desk.so_no}`} confirmSubmit={{ title: (`Take payment — ${desk.so_no}`) + "?", body: `${inr(Number(amount || 0))} will be recorded against ${desk.so_no} at the selected counter.`, confirmLabel: "Take payment" }} size="sm" submitLabel="Take payment" disabled={!loc || !(Number(amount) > 0)}
      description={`Balance ${inr(desk.money.balance)}. The money counts at this counter.`}
      onSubmit={async ({ idempotencyKey }) => { const r = await api.post(`/collections/${desk.id}/payment`, { location_id: loc, method, amount: Number(amount), reference: ref || null }, { idempotencyKey }); onDone(); return r; }}>
      <Field label="Mode"><ChoiceChips value={method} onChange={(v) => setMethod(String(v))} options={METHODS} /></Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Amount" required><MoneyInput value={amount} onChange={setAmount} autoFocus /></Field>
        <Field label="Reference"><Input className="max-w-xs" value={ref} onChange={(e) => setRef(e.target.value)} placeholder="UPI ref, card slip" /></Field>
      </div>
    </FormDialog>
  );
}

/** Item by item, the quantities actually given; the balance taken with single or split payment modes. */
function HandoverDialog({ desk, loc, onClose, onDone }: { desk: Desk; loc: number | null; onClose: () => void; onDone: () => void }) {
  const { can } = useAuth();
  const open = desk.lines.filter((l) => l.open_qty > 0);
  const [qtys, setQtys] = useState<Record<number, string>>(Object.fromEntries(open.map((l) => [l.id, String(Math.min(l.open_qty, l.here_qty ?? l.open_qty))])));
  const [payRows, setPayRows] = useState<HandoverPayRow[]>([{ method: "cash", amount: desk.money.balance > 0 ? String(desk.money.balance) : "", reference: "" }]);
  const [amountTaken, setAmountTaken] = useState(desk.money.balance > 0 ? String(desk.money.balance) : "");
  const [allow, setAllow] = useState(false);
  const [reason, setReason] = useState("");
  const payErr = handoverPayError(payRows, desk.money.balance, amountTaken);
  return (
    <FormDialog open onOpenChange={(v) => !v && onClose()} title={`Hand over — ${desk.so_no}`} confirmSubmit={{ title: (`Hand over — ${desk.so_no}`) + "?", body: "The selected quantities will be handed over and cannot be handed over a second time.", confirmLabel: "Hand over" }} size="lg" submitLabel="Hand over" disabled={!loc || !Object.values(qtys).some((q) => Number(q) > 0) || !!payErr || (allow && !reason.trim())}
      description="Only what is given now; the rest stays outstanding. Pieces already handed over cannot go again."
      onSubmit={async ({ idempotencyKey }) => {
        const payments = payRows.filter((p) => Number(p.amount) > 0).map((p) => ({ method: p.method, amount: Number(p.amount), reference: p.reference.trim() || null }));
        const total = payRows.length > 1 ? Number(amountTaken || 0) : handoverPaySum(payRows);
        const r = await api.post<{ last_handover_id?: number; last_dispatch_no?: string }>(`/collections/${desk.id}/handover`, {
          location_id: loc, lines: Object.entries(qtys).filter(([, q]) => Number(q) > 0).map(([id, q]) => ({ line_id: Number(id), qty: Number(q) })),
          payments, ...(total > 0 || payRows.length > 1 ? { amount_taken: total } : {}), allow_unpaid: allow, reason: allow ? reason : null,
        }, { idempotencyKey });
        if (r.data?.last_handover_id) {
          openPrintPreview(`/print/collections/${r.data.last_handover_id}`, `Receipt ${r.data.last_dispatch_no ?? ""}`);
        }
        onDone();
        return r;
      }}>
      <MiniTable rows={open} columns={[
        { label: "Item", render: (l) => <span>{l.item_name}{l.size ? ` · ${l.size}` : ""}{(l.dhobi_stitch || (l.dhobi_mark && l.dhobi_mark !== "none")) && l.stitch_checked < l.qty && <span className="block text-xs text-warning">dhobi marking not checked</span>}</span> },
        { label: "Left", align: "right", render: (l) => qty(l.open_qty, l.uom) }, { label: "Here", align: "right", render: (l) => (l.here_qty === null ? "—" : qty(l.here_qty, l.uom)) },
        { label: "Give now", width: "w-36", align: "right", render: (l) => <NumberStepper uom={l.uom} min={0} max={l.open_qty} value={qtys[l.id] ?? ""} onChange={(v) => setQtys({ ...qtys, [l.id]: v })} /> },
      ]} />
      {desk.money.balance > 0
        ? <HandoverPayments rows={payRows} balance={desk.money.balance} amountTaken={amountTaken} onChange={setPayRows} onAmountTakenChange={setAmountTaken} />
        : <p className="rounded-lg border bg-muted/20 px-3 py-2.5 text-sm text-success">Paid in full. Nothing to collect.</p>}
      {desk.money.balance > 0 && can("collections.release_unpaid") && <SwitchRow label="Hand over with a balance unpaid" hint="Logged with your name and the reason" checked={allow} onChange={setAllow} />}
      {allow && <Field label="Reason" required><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="School pays at month end" /></Field>}
    </FormDialog>
  );
}

function CallDialog({ soId, phone, onClose, onDone }: { soId: number; phone: string | null; onClose: () => void; onDone: () => void }) {
  const [result, setResult] = useState("no_answer");
  const [prefers, setPrefers] = useState("");
  const [next, setNext] = useState("");
  const [note, setNote] = useState("");
  return (
    <FormDialog open onOpenChange={(v) => !v && onClose()} title="Log a call" size="sm" submitLabel="Save" description={phone ? `Called ${phone}` : undefined}
      onSubmit={async () => { const r = await api.post("/contact-attempts", { ref_type: "order", ref_id: soId, phone, result, prefers: prefers || null, next_call_at: next ? next.replace("T", " ") + ":00" : null, note: note || null }); onDone(); return r; }}>
      <Field label="Result"><ChoiceChips value={result} onChange={(v) => setResult(String(v))} options={Object.entries(RESULT).filter(([k]) => k !== "message_sent").map(([value, label]) => ({ value, label }))} /></Field>
      <Field label="Collects at"><ChoiceChips value={prefers} onChange={(v) => setPrefers(String(v) === prefers ? "" : String(v))} options={[{ value: "school", label: "The school" }, { value: "shop", label: "The shop" }]} /></Field>
      <Field label="Call again"><DateTimeInput value={next} onChange={setNext} /></Field>
      <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
    </FormDialog>
  );
}

const MARK_METHODS = [
  { value: "", label: "All methods" },
  { value: "stitch", label: "Stitch" },
  { value: "print", label: "Print" },
  { value: "engrave", label: "Engrave" },
  { value: "paint", label: "Paint" },
  { value: "label", label: "Label" },
];

/** The location's dhobi marking list: inside work (/done), outside batches (send-out / back / batch slip), checks. */
function StitchList({ loc, locationFilter }: { loc: number | null; locationFilter: ReactNode }) {
  const list = useServerList<StitchJob, { counts: Record<string, number> }>(
    listFetcher("/stitch-jobs", { location_id: loc ?? undefined }),
    { defaultSort: "date", defaultDir: "desc", filterKeys: ["status", "method", "worker", "overdue"], tabKeys: ["status", "overdue"], defaultFilters: { status: "open" } },
  );
  const [selected, setSelected] = useState<number[]>([]);
  const [sendBatch, setSendBatch] = useState<number[] | null>(null);
  const c = list.summary?.counts ?? {};
  const isOverdueTab = list.filters.overdue === "1";
  const statusVal = isOverdueTab ? "overdue" : (list.filters.status || "open");

  const toggle = (id: number, on: boolean) => {
    setSelected((prev) => (on ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((x) => x !== id)));
  };
  const reloadAndClear = () => {
    setSelected([]);
    list.reload();
  };

  return (
    <div className="space-y-2.5 pt-2">
      <ListTabs
          ariaLabel="Marking status"
          value={statusVal}
          onValueChange={(s) => {
            setSelected([]);
            if (s === "overdue") list.setFilters({ status: "sent_out", overdue: "1" });
            else list.setFilters({ status: s, overdue: "" });
          }}
          tabs={[
            { value: "open", label: "To do", count: c.to_do ?? c.open },
            { value: "sent_out", label: "Sent out", count: c.sent_out },
            { value: "stitched", label: "Done", count: c.stitched },
            { value: "checked", label: "Checked", count: c.checked },
            { value: "overdue", label: "Overdue", count: c.overdue },
            { value: "any", label: "All" },
          ]}
        />
      <div data-list-card="" className="min-w-0 rounded-lg border bg-card">
        <div data-list-filters="" className="flex flex-wrap items-center gap-2 border-b p-3">
          {locationFilter}
          <SearchInput value={list.search} onChange={(e) => list.setSearch(e.target.value)} aria-label="Search marking jobs"
            placeholder="Job, student, order or batch…" containerClassName="w-full sm:min-w-44 sm:flex-1" />
          <MoreFilters list={list} main={[locationFilter]} more={[
            <NativeSelect key="worker" aria-label="Worker"
              value={list.filters.worker ?? ""}
              onChange={(v) => list.setFilter("worker", v)}
              placeholder="All workers"
              options={[
                { value: "staff", label: "Our staff" },
                { value: "outside", label: "Outside shops" },
              ]}
            />,
            <NativeSelect key="method" aria-label="Marking method" value={list.filters.method ?? ""} onChange={(v) => list.setFilter("method", v)}
              placeholder="All methods" options={MARK_METHODS} />,
          ]} />
          {selected.length > 0 && (
            <Button size="sm" onClick={() => setSendBatch(selected)}>
              <Send className="h-4 w-4" /> Send out ({selected.length})
            </Button>
          )}
          <Button size="sm" variant="outline" disabled={!loc} onClick={() => openPrintPreview(`/print/stitch-sheet?location_id=${loc}`, "Dhobi marking sheet")}>
            <Printer className="h-4 w-4" /> Instruction sheet
          </Button>
        </div>
        <div className="min-w-0 p-3">
          <StitchTable rows={list.rows} selected={selected} onToggle={toggle} onChanged={reloadAndClear} />
        </div>
        {list.pagination && <PaginationBar page={list.page} perPage={list.perPage} total={list.pagination.total} totalPages={list.pagination.total_pages}
          loading={list.loading} onPage={list.setPage} onPerPage={list.setPerPage} itemLabel="jobs" />}
      </div>

      {sendBatch && (
        <SendOutDialog
          jobIds={sendBatch}
          onClose={() => setSendBatch(null)}
          onDone={() => { setSendBatch(null); reloadAndClear(); }}
        />
      )}
    </div>
  );
}

function StitchTable({
  rows,
  selected = [],
  onToggle,
  onChanged,
}: {
  rows: StitchJob[];
  selected?: number[];
  onToggle?: (id: number, on: boolean) => void;
  onChanged: () => void;
}) {
  const [doneJob, setDoneJob] = useState<StitchJob | null>(null);
  const [sendIds, setSendIds] = useState<number[] | null>(null);
  const [backJob, setBackJob] = useState<StitchJob | null>(null);
  const [cancel, setCancel] = useState<StitchJob | null>(null);
  const [billBatch, setBillBatch] = useState<string | null>(null);
  const { can } = useAuth();

  const check = async (j: StitchJob) => {
    try { await api.post(`/stitch-jobs/${j.id}/checked`, {}, { idempotencyKey: newIdempotencyKey() }); toast.success("Checked"); onChanged(); }
    catch (e) { toast.error(errorMessage(e)); }
  };

  return (
    <>
      <MiniTable rows={rows} defaultSort="created_at" defaultDir="desc" empty="No dhobi marking jobs here" columns={[
        ...(onToggle ? [{
          label: "",
          render: (j: StitchJob) => j.status === "to_do" ? (
            <Checkbox aria-label={`Select ${j.job_no}`} checked={selected.includes(j.id)} onCheckedChange={(v) => onToggle(j.id, Boolean(v))} />
          ) : null,
        }] : []),
        {
          label: "Job",
          sortKey: "job_no",
          sortValue: (j: StitchJob) => j.job_no,
          render: (j: StitchJob) => (
            <span>
              <span className="font-mono text-xs">{j.job_no}</span>
              <span className="block text-xs text-muted-foreground">{j.so_no ?? j.bill_no}</span>
              {j.batch_no && <span className="block text-xs text-muted-foreground">{j.batch_no}{j.bill_id ? " · billed" : ""}</span>}
            </span>
          ),
        },
        {
          label: "Added",
          sortKey: "created_at",
          sortValue: (j: StitchJob) => j.created_at,
          render: (j: StitchJob) => formatDate(j.created_at),
        },
        {
          label: "Dhobi no.",
          render: (j: StitchJob) => (
            <span>
              <strong className="block text-base">{j.dhobi_no}</strong>
              <StatusBadge value={j.method} />
            </span>
          ),
        },
        {
          label: "Student",
          render: (j: StitchJob) => (
            <span>
              {j.student_name ?? "—"}
              <span className="block text-xs text-muted-foreground">{[j.class_name, j.school_name].filter(Boolean).join(" · ")}</span>
            </span>
          ),
        },
        {
          label: "Pieces & instruction",
          render: (j: StitchJob) => (
            <span>
              <span className="font-medium">{qty(j.qty, j.uom)} · {j.label}</span>
              <span className="block text-xs text-muted-foreground">{j.instruction}</span>
            </span>
          ),
        },
        {
          label: "Status",
          sortKey: "expected_back",
          sortValue: (j: StitchJob) => j.expected_back,
          render: (j: StitchJob) => (
            <span>
              <span className="flex flex-wrap items-center gap-1">
                <StatusBadge value={j.status} label={statusLabel(j.status)} />
                {j.overdue && <StatusBadge value="overdue" />}
              </span>
              {j.outside_party_name && (
                <span className="block text-xs text-muted-foreground">
                  at {j.outside_party_name}{j.sent_qty ? ` · back ${j.returned_qty}/${j.sent_qty}` : ""}{j.expected_back ? ` · due ${formatDate(j.expected_back)}` : ""}
                </span>
              )}
              {j.stitched_by_name && <span className="block text-xs text-muted-foreground">by {j.stitched_by_name}</span>}
              {j.checked_by_name && <span className="block text-xs text-muted-foreground">checked by {j.checked_by_name}</span>}
              {(j.rate !== null || j.cost !== null) && (
                <span className="block text-xs text-muted-foreground tabular-nums">
                  {j.rate !== null ? `@ ${inr(j.rate)}` : ""}{j.cost !== null ? ` · cost ${inr(j.cost)}` : ""}
                </span>
              )}
            </span>
          ),
        },
        {
          label: "",
          render: (j: StitchJob) => (j.batch_no || ["to_do", "sent_out", "stitched"].includes(j.status)) && (
            <RowActionsMenu ariaLabel={`Actions for ${j.job_no}`}>
              {j.batch_no && <DropdownMenuItem onSelect={() => openPrintPreview(`/print/marking-batches/${encodeURIComponent(j.batch_no!)}`, `Batch ${j.batch_no}`)}><Printer className="h-4 w-4" /> Print batch slip</DropdownMenuItem>}
              {j.batch_no && !j.bill_id && j.status === "checked" && can("accounts.manage") && <DropdownMenuItem onSelect={() => setBillBatch(j.batch_no)}>Make the shop's bill</DropdownMenuItem>}
              {j.status === "to_do" && (
                <>
                  <DropdownMenuItem onSelect={() => setDoneJob(j)}><Scissors className="h-4 w-4" /> Mark done</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setSendIds([j.id])}><Send className="h-4 w-4" /> Send out</DropdownMenuItem>
                </>
              )}
              {j.status === "sent_out" && (
                <DropdownMenuItem onSelect={() => setBackJob(j)}><RotateCcw className="h-4 w-4" /> Record return</DropdownMenuItem>
              )}
              {j.status === "stitched" && <DropdownMenuItem onSelect={() => void check(j)}><CheckCheck className="h-4 w-4" /> Mark checked</DropdownMenuItem>}
              {(j.status === "to_do" || j.status === "sent_out" || j.status === "stitched") && (
                <DropdownMenuItem onSelect={() => setCancel(j)}>Cancel job</DropdownMenuItem>
              )}
            </RowActionsMenu>
          ),
        },
      ]} />
      {doneJob && <DoneDialog job={doneJob} onClose={() => setDoneJob(null)} onDone={() => { setDoneJob(null); onChanged(); }} />}
      {sendIds && <SendOutDialog jobIds={sendIds} onClose={() => setSendIds(null)} onDone={() => { setSendIds(null); onChanged(); }} />}
      {backJob && <BackDialog job={backJob} onClose={() => setBackJob(null)} onDone={() => { setBackJob(null); onChanged(); }} />}
      {billBatch && <BatchBillDialog batch={billBatch} onClose={() => setBillBatch(null)} onDone={() => { setBillBatch(null); onChanged(); }} />}
      {cancel && (
        <ReasonDialog
          title={`Cancel ${cancel.job_no}?`}
          submit="Cancel job"
          onClose={() => setCancel(null)}
          onSubmit={async (reason, key) => { const r = await api.post(`/stitch-jobs/${cancel.id}/cancel`, { reason }, { idempotencyKey: key }); onChanged(); return r; }}
        />
      )}
    </>
  );
}

function DoneDialog({ job, onClose, onDone }: { job: StitchJob; onClose: () => void; onDone: () => void }) {
  const [staff, setStaff] = useState<number | null>(null);
  const [rate, setRate] = useState("");
  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      title={`Marked done — dhobi no. ${job.dhobi_no}`} confirmSubmit={{ title: (`Marked done — dhobi no. ${job.dhobi_no}`) + "?", body: "These pieces will be marked as completed.", confirmLabel: "Mark done" }}
      size="sm"
      submitLabel="Mark done"
      description={`${qty(job.qty, job.uom)} · ${job.label} · ${job.instruction}`}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(`/stitch-jobs/${job.id}/done`, {
          staff_id: staff,
          rate: rate ? Number(rate) : null,
        }, { idempotencyKey });
        onDone();
        return r;
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Done by (staff)"><StaffSelect value={staff} onChange={setStaff} /></Field>
        <Field label="Piece rate (optional)"><MoneyInput value={rate} min={0} onChange={setRate} placeholder="0.00" /></Field>
      </div>
    </FormDialog>
  );
}

/** GA3-26 #1 — the marking shop's bill for what came back of one outside batch: made once, payable to the shop. */
function BatchBillDialog({ batch, onClose, onDone }: { batch: string; onClose: () => void; onDone: () => void }) {
  const [billNo, setBillNo] = useState("");
  const [gst, setGst] = useState("0");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Make the shop's bill for ${batch}`} size="sm" submitLabel="Make the bill"
      description="Bills what came back at the rate fixed when it was sent, once the pieces have been checked. A batch is billed once — wait until everything is back and checked if more is expected."
      confirmSubmit={{ title: `Bill ${batch}?`, body: "A bill is made in Accounts, payable to the marking shop. It cannot be made again for this batch." }}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(`/stitch-jobs/batches/${encodeURIComponent(batch)}/bill`, { bill_no: billNo.trim() || undefined, tax_rate: Number(gst) || 0 }, { idempotencyKey });
        onDone();
        return r;
      }}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Shop's bill number" hint="Empty = we number it"><Input value={billNo} onChange={(e) => setBillNo(e.target.value)} placeholder="e.g. MK/118" /></Field>
        <Field label="GST on it (%)"><NumberStepper uom="%" min={0} max={40} value={gst} onChange={setGst} /></Field>
      </div>
    </FormDialog>
  );
}

function SendOutDialog({ jobIds, onClose, onDone }: { jobIds: number[]; onClose: () => void; onDone: () => void }) {
  const [partyId, setPartyId] = useState<number | null>(null);
  const [rate, setRate] = useState("");
  const [expectedBack, setExpectedBack] = useState(() => addDaysIso(todayIso(), 1) ?? todayIso());
  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      title={jobIds.length === 1 ? "Send job to outside marking shop" : `Send ${jobIds.length} jobs out for marking`} confirmSubmit={{ title: (jobIds.length === 1 ? "Send job to outside marking shop" : `Send ${jobIds.length} jobs out for marking`) + "?", body: "These jobs will be sent to the selected outside marking shop.", confirmLabel: "Send out" }}
      size="sm"
      submitLabel="Send out"
      disabled={!partyId}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post<{ batch_no: string }>("/stitch-jobs/send-out", {
          job_ids: jobIds,
          party_id: partyId,
          rate: rate ? Number(rate) : null,
          expected_back: expectedBack || null,
        }, { idempotencyKey });
        if (r.data?.batch_no) {
          openPrintPreview(`/print/marking-batches/${encodeURIComponent(r.data.batch_no)}`, `Marking batch ${r.data.batch_no}`);
        }
        onDone();
        return r;
      }}
    >
      <Field label="Outside marking shop / job worker" required>
        <PartyPicker role="job_worker" value={partyId} onChange={(p) => setPartyId(p?.id ?? null)} placeholder="Pick job worker or shop…" />
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Agreed rate per piece"><MoneyInput value={rate} min={0} onChange={setRate} placeholder="0.00" /></Field>
        <Field label="Expected back date"><DateInput value={expectedBack} onChange={setExpectedBack} presets={["tomorrow", "+7"]} /></Field>
      </div>
    </FormDialog>
  );
}

function BackDialog({ job, onClose, onDone }: { job: StitchJob; onClose: () => void; onDone: () => void }) {
  const remaining = Math.max(0.001, Math.round(((job.sent_qty ?? job.qty) - job.returned_qty) * 1000) / 1000);
  const [backQty, setBackQty] = useState(String(remaining));
  const [rate, setRate] = useState(job.rate !== null ? String(job.rate) : "");
  return (
    <FormDialog
      open
      onOpenChange={(v) => !v && onClose()}
      title={`Receive back — ${job.job_no} (dhobi no. ${job.dhobi_no})`} confirmSubmit={{ title: (`Receive back — ${job.job_no} (dhobi no. ${job.dhobi_no})`) + "?", body: "The entered quantity will be received back from the outside marking shop.", confirmLabel: "Record returned" }}
      size="sm"
      submitLabel="Record returned"
      description={`${job.outside_party_name ?? "Outside shop"} · ${job.returned_qty} of ${job.sent_qty ?? job.qty} back so far`}
      disabled={!(Number(backQty) > 0)}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(`/stitch-jobs/${job.id}/back`, {
          qty: Number(backQty),
          rate: rate ? Number(rate) : null,
        }, { idempotencyKey });
        onDone();
        return r;
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Quantity returned now" required>
          <NumberStepper value={backQty} uom={job.uom} min={0.001} max={remaining} onChange={setBackQty} />
        </Field>
        <Field label="Piece rate"><MoneyInput value={rate} min={0} onChange={setRate} placeholder="0.00" /></Field>
      </div>
    </FormDialog>
  );
}

/** Print: the open stitch jobs of a location — dhobi number large, the student and the pieces. */
export function StitchSheetPrint() {
  const loc = new URLSearchParams(window.location.search).get("location_id");
  const d = useFetch<StitchJob[]>("/stitch-jobs", { location_id: loc ?? undefined, status: "open", per_page: 500 });
  return (
    <div className="p-6 text-sm">
      <h1 className="mb-1 text-xl font-bold">Dhobi marking</h1>
      <p className="mb-4 text-xs">Printed {formatDateTime(new Date().toISOString())} · {d.data?.[0]?.location_name ?? ""}</p>
      <table className="w-full border-collapse">
        <thead><tr className="border-b-2 text-left"><th className="py-1">Dhobi no.</th><th>Student</th><th>Method</th><th>Pieces</th><th>Instruction</th><th>Order</th><th>Done</th></tr></thead>
        <tbody>{(d.data ?? []).map((j) => (
          <tr key={j.id} className="border-b align-top">
            <td className="py-2 text-2xl font-bold">{j.dhobi_no}</td><td>{j.student_name}<span className="block text-xs">{[j.class_name, j.school_name].filter(Boolean).join(" · ")}</span></td>
            <td className="py-2 font-medium">{statusLabel(j.method)}</td><td>{qty(j.qty, j.uom)} · {j.label}</td><td>{j.instruction}</td><td className="font-mono text-xs">{j.so_no ?? j.bill_no}</td><td>☐</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}
