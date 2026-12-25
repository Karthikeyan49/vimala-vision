import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Ban, Banknote, CalendarDays, FilePlus2, IndianRupee, Pencil, Percent, Plus } from "lucide-react";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormSummary } from "@/components/erp/FormSections";
import { FormPageLoading, FormRoute, useRouteForm } from "@/components/erp/formSurface";
import { RecordPicker, WordSelect } from "@/components/erp/Pickers";
import { Facts, RecordDrawer } from "@/components/erp/RecordDrawer";
import { RecordRoute } from "@/components/erp/recordSurface";
import { Screen, TabbedList } from "@/components/erp/Screen";
import { DateInput, DateRangeInput, FieldGroup, MoneyInput, PercentInput, ReadonlyValue } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { ListTabs } from "@/components/list/ListTabs";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useRecord } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { formatDate, inr, todayIso } from "@/lib/format";
import { AccountSelect, cancelEntry, entryTabs, madeBy, type EntrySummary, type GstSplit, type People } from "./shared";

interface Income { id: number; income_no: string; type: string; amount: number; received_on: string; account_id: number; account_name: string; customer_id: number | null; customer_name: string | null; received_from: string; reference: string; note: string; gst_rate: number | null; hsn_code: string; status: "posted" | "cancelled" }
type IncomeDetail = Income & People & { gst: GstSplit | null };

const fetchIncome = listFetcher<Income, EntrySummary>("/admin/other-income");
const from = (i: Income) => i.customer_name ?? i.received_from;

export default function OtherIncome() {
  const { canEdit } = useAuth();
  const list = useServerList(fetchIncome, { defaultSort: "date", defaultDir: "desc", filterKeys: ["status", "type", "from", "to"], defaultFilters: { status: "posted" }, tabKeys: ["status"], byService: false });
  return (
    <Screen code="AC-03" title="Other income" description="Money that is not a recharge and not an item sale: a new connection charge, scrap sold, interest. Recharges are on Collections, items on Sales." subtitle={list.summary ? `${inr(list.summary.amount)} received in this list` : undefined}
      actions={<>{canEdit("other_income") && <Button asChild><Link to="/other-income/new"><Plus className="h-4 w-4" /> Add income</Link></Button>}
        <ListExport list={list} spec={{ key: "other-income", title: "Other income", columns: [["no", "Number", (i) => i.income_no], ["date", "Date", (i) => formatDate(i.received_on)], ["type", "Type", (i) => i.type], ["from", "Received from", from], ["note", "Note", (i) => i.note], ["ref", "Reference", (i) => i.reference], ["in", "Received in", (i) => i.account_name], ["gst", "GST %", (i) => i.gst_rate], ["amount", "Amount", (i) => i.amount], ["status", "Status", (i) => (i.status === "posted" ? "Saved" : "Cancelled")]] }} /></>}>
      <TabbedList>
        <ListTabs ariaLabel="Status" value={list.filters.status} onValueChange={(v) => list.setFilter("status", v)} tabs={entryTabs(list.summary)} />
        <ListShell list={list} rowHref={(i) => `/other-income/${i.id}`} rowLabel={(i) => i.income_no} searchPlaceholder="Number, name, note or reference…" itemLabel="entries" empty="No other income here"
          mainFilter={<><WordSelect list="income_type" value={list.filters.type} placeholder="All types" aria-label="Type" clearable onChange={(v) => list.setFilter("type", v)} />
            <DateRangeInput from={list.filters.from} to={list.filters.to} presets={["month", "lastMonth"]} onChange={(a, b) => list.setFilters({ from: a, to: b })} /></>}
          columns={[
            { key: "number", label: "Income", sortKey: "number", render: (i) => <span className="font-medium text-foreground">{i.income_no}</span> },
            { key: "date", label: "Date", sortKey: "date", render: (i) => formatDate(i.received_on) }, { key: "type", label: "Type", sortKey: "type", render: (i) => i.type },
            { key: "from", label: "Received from", render: (i) => <>{from(i) || "—"}{i.note && <small className="block text-xs text-muted-foreground">{i.note}</small>}</> }, { key: "in", label: "Received in", render: (i) => i.account_name },
            { key: "amount", label: "Amount", sortKey: "amount", align: "right", render: (i) => <span className={i.status === "cancelled" ? "text-muted-foreground line-through" : "font-medium"}>{inr(i.amount)}</span> },
          ]} />
      </TabbedList>
    </Screen>
  );
}

const blank = () => ({ type: "", amount: "", received_on: todayIso(), account_id: "", account_name: "", customer_id: "", received_from: "", reference: "", note: "", gst_rate: "", hsn_code: "" });
type Form = ReturnType<typeof blank>;

export function OtherIncomeFormPage() {
  const navigate = useNavigate();
  const { editId, form, setForm, error, dirty } = useRouteForm({ blank, load: async (id) => { const i = (await api.get<IncomeDetail>(`/admin/other-income/${id}`)).data; return { type: i.type, amount: String(i.amount), received_on: i.received_on, account_id: String(i.account_id), account_name: i.account_name, customer_id: i.customer_id ? String(i.customer_id) : "", received_from: i.received_from, reference: i.reference, note: i.note, gst_rate: i.gst_rate === null ? "" : String(i.gst_rate), hsn_code: i.hsn_code }; } });
  if (!form) return <FormPageLoading error={error} what="the income" />;
  const back = editId ? `/other-income/${editId}` : "/other-income";
  return <FormRoute backTo={back} backLabel="Other income" dirty={dirty}><IncomeForm id={editId} form={form as Form} set={(p) => setForm((f) => ({ ...f!, ...p }))} onClose={() => navigate(back)} onSaved={(id) => setTimeout(() => navigate(`/other-income/${id}`, { replace: true }), 0)} /></FormRoute>;
}

function IncomeForm({ id, form, set, onClose, onSaved }: { id: number | null; form: Form; set: (p: Partial<Form>) => void; onClose: () => void; onSaved: (id: number) => void }) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const rate = Number(form.gst_rate) || 0; const amount = Number(form.amount) || 0;
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={id ? "Edit other income" : "New other income"} submitLabel="Save income" size="lg" onFieldErrors={setErrors}
      summary={<FormSummary rows={[{ label: "Type", value: form.type || "—" }, { label: "Date", value: formatDate(form.received_on) }, ...(rate ? [{ label: `GST inside, ${rate}%`, value: inr(amount * rate / (100 + rate)) }] : []), { label: "Amount", value: inr(amount), strong: true }]} />}
      onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = id ? await api.put<IncomeDetail>(`/admin/other-income/${id}`, form, { idempotencyKey }) : await api.post<IncomeDetail>("/admin/other-income", form, { idempotencyKey }); onSaved(r.data.id); return r; }}>
      <FieldGroup title="Income">
        <Field label="Type" required error={errors.type}><WordSelect list="income_type" value={form.type} aria-label="Type" onChange={(type) => set({ type })} /></Field>
        {id ? <Field label="Amount" hint="To change the amount, date or account, cancel this entry and add it again"><ReadonlyValue>{inr(form.amount)}</ReadonlyValue></Field>
          : <Field label="Amount" required error={errors.amount}><MoneyInput value={form.amount} onChange={(v) => set({ amount: v })} /></Field>}
        {id ? <Field label="Date"><ReadonlyValue>{formatDate(form.received_on)}</ReadonlyValue></Field>
          : <Field label="Date" required error={errors.received_on}><DateInput value={form.received_on} max={todayIso()} presets={["today", "yesterday"]} onChange={(received_on) => set({ received_on })} /></Field>}
        {id ? <Field label="Received in"><ReadonlyValue>{form.account_name}</ReadonlyValue></Field>
          : <Field label="Received in" required error={errors.account_id}><AccountSelect page="other-income" aria-label="Received in" value={form.account_id} onChange={(account_id) => set({ account_id })} /></Field>}
        <Field label="Note" error={errors.note} className="sm:col-span-2"><Input value={form.note} maxLength={255} onChange={(e) => set({ note: e.target.value })} /></Field>
      </FieldGroup>
      <FieldGroup title="More details" collapsible summary="Who paid, reference and GST">
        <Field label="Customer" error={errors.customer_id}><RecordPicker kind="customer" create={false} value={form.customer_id} clearLabel="Not a customer" placeholder="Name, mobile or user ID" onChange={(o) => set({ customer_id: o?.value ?? "" })} /></Field>
        {!form.customer_id && <Field label="Received from" error={errors.received_from}><Input value={form.received_from} onChange={(e) => set({ received_from: e.target.value })} /></Field>}
        <Field label="Reference" error={errors.reference}><Input value={form.reference} onChange={(e) => set({ reference: e.target.value })} /></Field>
        <Field label="GST inside" error={errors.gst_rate} hint="Then it is in the sales register"><PercentInput value={form.gst_rate} onChange={(gst_rate) => set({ gst_rate })} /></Field>
        <Field label="HSN or SAC" error={errors.hsn_code} hint="For the HSN summary"><Input value={form.hsn_code} maxLength={10} inputMode="numeric" onChange={(e) => set({ hsn_code: e.target.value })} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}

export function OtherIncomeDetailPage() {
  const id = Number(useParams().id);
  const { canEdit, modules } = useAuth();
  const { data: i, loading, error, reload } = useRecord<IncomeDetail>("/admin/other-income", id);
  const live = !!i && i.status === "posted" && canEdit("other_income");
  return (
    <RecordRoute backTo="/other-income" backLabel="Other income">
      <RecordDrawer open onOpenChange={() => undefined} loading={loading && !i} error={error} icon={FilePlus2} title={i?.income_no ?? "Other income"} eyebrow={i?.made_by ? `Saved by ${i.made_by}` : undefined} badge={i && <StatusBadge value={i.status} />} subtitle={i ? [i.type, from(i)].filter(Boolean).join(" · ") : undefined}
        actions={live && <><Button variant="outline" onClick={async () => { if (await cancelEntry(`/admin/other-income/${id}`, "Cancel this income?")) void reload(); }}><Ban className="h-4 w-4" /> Cancel income</Button><Button variant="outline" asChild><Link to={`/other-income/${id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link></Button></>}
        figures={i ? [{ label: "Amount", value: inr(i.amount), sub: i.status === "cancelled" ? "Not counted" : "Counted", icon: IndianRupee }, { label: "Date", value: formatDate(i.received_on), sub: i.type, icon: CalendarDays }, { label: "Received in", value: i.account_name, sub: "Cash and bank", icon: Banknote }, { label: "GST inside", value: i.gst ? inr(i.gst.cgst + i.gst.sgst + i.gst.igst) : "None", sub: i.gst ? `${inr(i.gst.taxable)} before GST` : "No GST in it", icon: Percent }] : undefined}>
        {i && <>
          {i.status === "cancelled" && <p className="rounded-lg border bg-muted px-4 py-3 text-sm">Cancelled: {i.cancel_reason}</p>}
          <Facts title="Details" cols={2} items={[["Received from", i.customer_id && (!modules || modules.includes("customers")) ? <Link className="text-primary hover:underline" to={`/customers/${i.customer_id}`}>{i.customer_name}</Link> : from(i)], ["Reference", i.reference], ["Note", i.note], ["GST", i.gst_rate ? `${i.gst_rate}%` : null], ["HSN or SAC", i.hsn_code], ...madeBy(i)]} />
        </>}
      </RecordDrawer>
    </RecordRoute>
  );
}
