import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { CalendarDays, Hash, IndianRupee, Phone, Plus, Printer, ReceiptText, UserCog, UserRound } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { FigureRow } from "@/components/erp/FigureRow";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { RecordRoute } from "@/components/erp/recordSurface";
import { FormPage } from "@/components/erp/FormPage";
import { FormSummary } from "@/components/erp/FormSections";
import { RecordPicker, type LookupOption } from "@/components/erp/Pickers";
import { DateInput, DateRangeInput, FieldGroup } from "@/components/forms";
import { Field, NativeSelect } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { askReason } from "@/lib/confirm";
import { formatDate, inr, todayIso } from "@/lib/format";
import { PAY_BY, payWord } from "@/lib/money";
import { useService, userRefLabel } from "@/lib/service";
import { PaymentFields, usePayment, type Bill, type OpenMonths } from "./payment";
import { printBill } from "./printBill";

const fetchBills = listFetcher<Bill, { total: number; cash: number; gpay: number; online: number; with_staff: number }>("/admin/collections");
const billState = (b: Pick<Bill, "status" | "with_staff">) => (b.status === "cancelled" ? { value: "cancelled", label: "Cancelled" } : b.with_staff ? { value: "with_staff", label: "Cash with staff" } : { value: "paid", label: "In office" });

/** Every bill, with who took the money and how. */
export default function Collections() {
  const { canEdit } = useAuth();
  const list = useServerList(fetchBills, { defaultSort: "number", defaultDir: "desc", filterKeys: ["employee_id", "from", "to", "method", "hub_id", "with_staff", "status"] });
  const s = list.summary;
  return (
    <Screen code="RC-02" title="Collections" description="Every payment with its bill. The amounts are the full recharge; the provider's part is taken off under Accounts."
      actions={<>{canEdit("collections") && <Button asChild><Link to="/collections/new"><Plus className="h-4 w-4" /> Collect payment</Link></Button>}
        <ListExport list={list} spec={{ key: "collections", title: "Collections", columns: [["no", "Bill", (b) => b.receipt_no], ["date", "Date", (b) => formatDate(b.collected_on)], ["customer", "Customer", (b) => b.customer_name], ["service", "Service", (b) => b.service], ["ref", "User ID", (b) => b.user_ref], ["amount", "Amount", (b) => b.amount], ["by", "Paid by", (b) => payWord(b.method)], ["refno", "Reference", (b) => b.reference], ["staff", "Collected by", (b) => b.staff], ["state", "Status", (b) => billState(b).label]] }} /></>}>
      {s && <FigureRow className="mb-4" items={[{ label: "Collected", value: inr(s.total), sub: "In this list" }, { label: "Cash", value: inr(s.cash) }, { label: "Google Pay and online", value: inr(s.gpay + s.online) }, { label: "Cash with staff", value: inr(s.with_staff), sub: "Not handed over yet", tone: s.with_staff > 0 ? "warn" : "default" }]} />}
      <ListShell list={list} rowHref={(b) => `/collections/${b.id}`} searchPlaceholder="Bill, customer, mobile or user ID…" itemLabel="bills" empty="No payments here" rowLabel={(b) => b.receipt_no}
        mainFilter={<RecordPicker kind="staff" aria-label="Staff" value={list.filters.employee_id} clearLabel="All staff" onChange={(o) => list.setFilter("employee_id", o?.value ?? "")} />}
        moreFilters={<>
          <Field label="Dates"><DateRangeInput from={list.filters.from} to={list.filters.to} onChange={(a, b) => { list.setFilter("from", a); list.setFilter("to", b); }} /></Field>
          <Field label="Paid by"><NativeSelect value={list.filters.method} placeholder="All" onChange={(v) => list.setFilter("method", v)} options={PAY_BY} /></Field>
          <Field label="Area"><RecordPicker kind="area" value={list.filters.hub_id} clearLabel="All areas" onChange={(o) => list.setFilter("hub_id", o?.value ?? "")} /></Field>
          <Field label="Cash"><NativeSelect value={list.filters.with_staff} placeholder="All" onChange={(v) => list.setFilter("with_staff", v)} options={[{ value: "1", label: "Still with staff" }]} /></Field>
          <Field label="Bills"><NativeSelect value={list.filters.status} placeholder="Good bills" onChange={(v) => list.setFilter("status", v)} options={[{ value: "cancelled", label: "Cancelled" }, { value: "all", label: "All" }]} /></Field>
        </>}
        columns={[
          { key: "no", label: "Bill", sortKey: "number", render: (b) => <span className="whitespace-nowrap"><span className="font-medium text-foreground">{b.receipt_no}</span><small className="block text-xs text-muted-foreground">{formatDate(b.collected_on)}</small></span> },
          { key: "customer", label: "Customer", sortKey: "customer", render: (b) => <>{b.customer_name}<small className="block text-xs text-muted-foreground">{b.service} {b.user_ref}</small></> }, { key: "area", label: "Area", minor: true, render: (b) => b.hub_name ?? "—" },
          { key: "staff", label: "Collected by", sortKey: "staff", render: (b) => b.staff ?? "—" }, { key: "method", label: "Paid by", render: (b) => <>{payWord(b.method)}{b.reference && <small className="block text-xs text-muted-foreground">{b.reference}</small>}</> },
          { key: "amount", label: "Amount", sortKey: "amount", align: "right", render: (b) => <span className={b.status === "cancelled" ? "line-through" : "font-medium"}>{inr(b.amount)}</span> }, { key: "status", label: "Status", render: (b) => <StatusBadge {...billState(b)} /> },
        ]} />
    </Screen>
  );
}

/** Collect payment: customer, months unpaid, amount, cash or Google Pay, reference. */
export function CollectForm() {
  const navigate = useNavigate(); const [params] = useSearchParams(); const service = useService();
  const [kid, setKid] = useState<number | null>(Number(params.get("connection")) || null);
  const { data: open, error } = useFetch<OpenMonths>(kid ? `/admin/collections/open/${kid}` : null);
  const pay = usePayment(open); const [on, setOn] = useState(todayIso()); const [print, setPrint] = useState(false);
  const [chosen, setChosen] = useState<LookupOption | null>(null);
  useEffect(() => { if (kid && !chosen) api.get<LookupOption | null>("/admin/lookup/connection", { id: kid, all: 1 }).then((r) => setChosen(r.data)).catch(() => undefined); }, [kid, chosen]);
  const save = (thenPrint: boolean) => async ({ idempotencyKey }: { idempotencyKey: string }) => {
    const r = await api.post<Bill>("/admin/collections", { ...pay.body, connection_id: kid, collected_on: on, ticket_id: Number(params.get("ticket")) || null }, { idempotencyKey });
    if (thenPrint) void printBill(r.data);
    setTimeout(() => navigate(`/collections/${r.data.id}`, { replace: true }), 0); return r;
  };
  const k = open?.connection;
  return (
    <FormPage title="Collect payment" icon={IndianRupee} backTo="/collections" backLabel="Collections" submitLabel={print ? "Save and print" : "Save"} disabled={!pay.ready} onCancel={() => navigate(-1)} onSubmit={save(print)}
      summary={<FormSummary title="Customer" rows={[{ label: "Name", value: k?.customer_name ?? "—" }, { label: "Mobile", value: k?.customer_phone ?? "—" }, { label: userRefLabel(k?.service), value: k ? `${k.service} ${k.user_ref ?? ""}` : "—" }, { label: "Plan", value: k?.plan_name || "—" }, { label: "Plan ends", value: k?.plan_end ? formatDate(k.plan_end) : "—" }, { label: "Unpaid", value: inr(open?.due ?? 0), strong: true }]} />}>
      <FieldGroup title="Customer">
        <Field label="Customer" required className="sm:col-span-2" hint="BSNL customers pay online themselves"><RecordPicker kind="connection" create={false} params={{ service: service || undefined, all: 1 }} value={kid} selected={chosen} placeholder="User ID, landline, mobile or name" onChange={(o) => { setChosen(o); setKid(o ? Number(o.value) : null); }} /></Field>
      </FieldGroup>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {open && (k?.service === "BSNL" ? <p className="rounded-lg border bg-muted px-4 py-3 text-sm">BSNL customers pay online themselves, so there is nothing to collect.</p> : (
        <FieldGroup title="Payment" cols={1}>
          <PaymentFields open={open} pay={pay} />
          <Field label="Date" required><DateInput value={on} onChange={setOn} max={todayIso()} presets={["today", "yesterday"]} /></Field>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="After saving">{([[false, "Save only"], [true, "Save and print"]] as const).map(([v, l]) => <Button key={l} type="button" role="radio" aria-checked={print === v} variant={print === v ? "default" : "outline"} onClick={() => setPrint(v)}>{v && <Printer className="h-4 w-4" />} {l}</Button>)}</div>
        </FieldGroup>))}
    </FormPage>
  );
}

export function BillPage() {
  const id = Number(useParams().id); const { canEdit, modules } = useAuth();
  const { data: b, loading, error, setData } = useRecord<Bill>("/admin/collections", id);
  const has = (m: string) => !modules || modules.includes(m);
  const cancel = async () => { const reason = await askReason({ title: `Cancel ${b?.receipt_no}?`, body: "The months become unpaid again and the money leaves the cash book. A month that is not recharged in the portal yet is taken back.", submit: "Cancel bill", destructive: true }); if (!reason) return; try { const r = await api.post<Bill>(`/admin/collections/${id}/cancel`, { reason }); setData(r.data); toast.success(r.message); } catch (e) { toast.error(errorMessage(e)); } };
  return (
    <RecordRoute backTo="/collections" backLabel="Collections">
      <RecordDrawer open onOpenChange={() => undefined} loading={loading && !b} error={error} icon={ReceiptText} title={b?.receipt_no ?? "Bill"} eyebrow={b?.service} badge={b && <StatusBadge {...billState(b)} />}
        facts={b ? [{ icon: UserRound, label: "Customer", value: b.customer_name, href: has("customers") ? `/customers/${b.customer_id}` : undefined }, { icon: Phone, label: "Mobile", value: b.customer_phone, href: `tel:${b.customer_phone}` }, { icon: CalendarDays, label: "Date", value: formatDate(b.collected_on) }, { icon: UserCog, label: "Collected by", value: b.staff }] : undefined}
        actions={b && <>{canEdit("collections") && b.status === "posted" && !b.handover_id && <Button variant="outline" onClick={() => void cancel()}>Cancel bill</Button>}<Button onClick={() => void printBill(b)}><Printer className="h-4 w-4" /> Print</Button></>}
        figures={b ? [{ label: "Paid", value: inr(b.amount), sub: payWord(b.method), icon: IndianRupee }, { label: "Months", value: b.lines.filter((l) => l.period_start).length || "—" }, { label: "Still open", value: inr(b.left), tone: b.left > 0 ? "warn" : "default", sub: "For this customer" }, { label: "Reference", value: b.reference || "—", icon: Hash }] : undefined}>
        {b && <>
          {b.status === "cancelled" && <p className="rounded-lg border bg-muted px-4 py-3 text-sm">Cancelled: {b.cancel_reason}</p>}
          <DrawerSection title="What was paid" aside={false}><MiniTable rows={b.lines} columns={[{ label: "For", render: (l) => <>{l.kind === "installation" ? "Installation charge" : l.kind === "advance" ? "Advance" : l.description}</> }, { label: "From", render: (l) => formatDate(l.period_start) }, { label: "To", render: (l) => formatDate(l.period_end) }, { label: "Amount", align: "right", render: (l) => inr(l.amount) }]} footer={[{ label: "Total", value: inr(b.amount), strong: true }]} /></DrawerSection>
          <Facts title="Details" cols={2} items={[[userRefLabel(b.service), b.user_ref], ["Address", [b.address, b.hub_name].filter(Boolean).join(", ")], ["Cash handover", b.handover_id ? <Link className="text-primary hover:underline" to={`/cash-handover/${b.handover_id}`}>{b.handover_no}</Link> : null], ["Ticket", b.ticket_id && has("tickets") ? <Link className="text-primary hover:underline" to={`/tickets/${b.ticket_id}`}>Open ticket</Link> : null], ["Note", b.note]]} />
        </>}
      </RecordDrawer>
    </RecordRoute>
  );
}
