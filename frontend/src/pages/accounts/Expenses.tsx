import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Ban, Banknote, CalendarDays, Camera, IndianRupee, Pencil, Percent, Plus, ReceiptText } from "lucide-react";
import { toast } from "sonner";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormSummary } from "@/components/erp/FormSections";
import { FormPageLoading, FormRoute, useRouteForm } from "@/components/erp/formSurface";
import { PhotoInput, PhotoTile } from "@/components/erp/PhotoTile";
import { RecordPicker, WordSelect } from "@/components/erp/Pickers";
import { DrawerSection, Facts, RecordDrawer } from "@/components/erp/RecordDrawer";
import { RecordRoute } from "@/components/erp/recordSurface";
import { Screen, TabbedList } from "@/components/erp/Screen";
import { CodeInput, DateInput, DateRangeInput, FieldGroup, MoneyInput, PercentInput, ReadonlyValue } from "@/components/forms";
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
import { errorMessage } from "@/lib/api/errors";
import { formatDate, formatDateTime, inr, todayIso } from "@/lib/format";
import { compressImage } from "@/lib/image";
import { AccountSelect, cancelEntry, entryTabs, madeBy, type EntrySummary, type GstSplit, type People } from "./shared";

interface Expense { id: number; expense_no: string; type: string; amount: number; expense_on: string; account_id: number; account_name: string; note: string; paid_to: string; employee_id: number | null; staff_name: string | null; bill_no: string; gstin: string; gst_rate: number | null; status: "posted" | "cancelled"; photos: number }
type ExpenseDetail = Omit<Expense, "photos"> & People & { gst: GstSplit | null; photos: { id: number; taken_at: string; removed: boolean }[] };

const fetchExpenses = listFetcher<Expense, EntrySummary>("/admin/expenses");

export default function Expenses() {
  const { canEdit } = useAuth();
  const list = useServerList(fetchExpenses, { defaultSort: "date", defaultDir: "desc", filterKeys: ["status", "type", "from", "to"], defaultFilters: { status: "posted" }, tabKeys: ["status"], byService: false });
  return (
    <Screen code="AC-02" title="Expenses" description="What the company spends: rent, fuel, salaries, repairs. Goods for the store are bought on Purchase orders and paid on Supplier payments." subtitle={list.summary ? `${inr(list.summary.amount)} spent in this list` : undefined}
      actions={<>{canEdit("expenses") && <Button asChild><Link to="/expenses/new"><Plus className="h-4 w-4" /> Add expense</Link></Button>}
        <ListExport list={list} spec={{ key: "expenses", title: "Expenses", columns: [["no", "Number", (e) => e.expense_no], ["date", "Date", (e) => formatDate(e.expense_on)], ["type", "Type", (e) => e.type], ["to", "Paid to", (e) => e.staff_name ?? e.paid_to], ["note", "Note", (e) => e.note], ["from", "Paid from", (e) => e.account_name], ["bill", "Bill number", (e) => e.bill_no], ["gstin", "GSTIN", (e) => e.gstin], ["gst", "GST %", (e) => e.gst_rate], ["amount", "Amount", (e) => e.amount], ["status", "Status", (e) => (e.status === "posted" ? "Saved" : "Cancelled")]] }} /></>}>
      <TabbedList>
        <ListTabs ariaLabel="Status" value={list.filters.status} onValueChange={(v) => list.setFilter("status", v)} tabs={entryTabs(list.summary)} />
        <ListShell list={list} rowHref={(e) => `/expenses/${e.id}`} rowLabel={(e) => e.expense_no} searchPlaceholder="Number, note, paid to or bill…" itemLabel="expenses" empty="No expenses here"
          mainFilter={<><WordSelect list="expense_type" value={list.filters.type} placeholder="All types" aria-label="Type" clearable onChange={(v) => list.setFilter("type", v)} />
            <DateRangeInput from={list.filters.from} to={list.filters.to} presets={["month", "lastMonth"]} onChange={(from, to) => list.setFilters({ from, to })} /></>}
          columns={[
            { key: "number", label: "Expense", sortKey: "number", render: (e) => <span className="font-medium text-foreground">{e.expense_no}</span> },
            { key: "date", label: "Date", sortKey: "date", render: (e) => formatDate(e.expense_on) }, { key: "type", label: "Type", sortKey: "type", render: (e) => e.type },
            { key: "note", label: "Note", render: (e) => { const to = e.staff_name ?? e.paid_to; return <>{e.note || to || "—"}{e.note && to && <small className="block text-xs text-muted-foreground">{to}</small>}</>; } }, { key: "from", label: "Paid from", render: (e) => e.account_name },
            { key: "photo", label: "Bill photo", minor: true, render: (e) => (e.photos ? <Camera className="h-4 w-4 text-muted-foreground" aria-label="Has a photo" /> : "—") }, { key: "amount", label: "Amount", sortKey: "amount", align: "right", render: (e) => <span className={e.status === "cancelled" ? "text-muted-foreground line-through" : "font-medium"}>{inr(e.amount)}</span> },
          ]} />
      </TabbedList>
    </Screen>
  );
}

const blank = () => ({ type: "", amount: "", expense_on: todayIso(), account_id: "", account_name: "", note: "", paid_to: "", employee_id: "", bill_no: "", gstin: "", gst_rate: "" });
type Form = ReturnType<typeof blank>;

export function ExpenseFormPage() {
  const navigate = useNavigate();
  const { editId, form, setForm, error, dirty } = useRouteForm({ blank, load: async (id) => { const e = (await api.get<ExpenseDetail>(`/admin/expenses/${id}`)).data; return { type: e.type, amount: String(e.amount), expense_on: e.expense_on, account_id: String(e.account_id), account_name: e.account_name, note: e.note, paid_to: e.paid_to, employee_id: e.employee_id ? String(e.employee_id) : "", bill_no: e.bill_no, gstin: e.gstin, gst_rate: e.gst_rate === null ? "" : String(e.gst_rate) }; } });
  if (!form) return <FormPageLoading error={error} what="the expense" />;
  const back = editId ? `/expenses/${editId}` : "/expenses";
  return <FormRoute backTo={back} backLabel={editId ? "Expense" : "Expenses"} dirty={dirty}><ExpenseForm id={editId} form={form as Form} set={(p) => setForm((f) => ({ ...f!, ...p }))} onClose={() => navigate(back)} onSaved={(id) => setTimeout(() => navigate(`/expenses/${id}`, { replace: true }), 0)} /></FormRoute>;
}

function ExpenseForm({ id, form, set, onClose, onSaved }: { id: number | null; form: Form; set: (p: Partial<Form>) => void; onClose: () => void; onSaved: (id: number) => void }) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [photo, setPhoto] = useState<File | null>(null);
  const rate = Number(form.gst_rate) || 0; const amount = Number(form.amount) || 0;
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={id ? "Edit expense" : "New expense"} submitLabel="Save expense" size="lg" onFieldErrors={setErrors}
      summary={<FormSummary rows={[{ label: "Type", value: form.type || "—" }, { label: "Date", value: formatDate(form.expense_on) }, ...(rate ? [{ label: `GST inside, ${rate}%`, value: inr(amount * rate / (100 + rate)) }] : []), { label: "Amount", value: inr(amount), strong: true }]} />}
      onSubmit={async ({ idempotencyKey }) => {
        setErrors({});
        const r = id ? await api.put<ExpenseDetail>(`/admin/expenses/${id}`, form, { idempotencyKey }) : await api.post<ExpenseDetail>("/admin/expenses", form, { idempotencyKey });
        if (photo) { try { await sendPhoto(r.data.id, photo); } catch (e) { toast.error(`The expense is saved. The photo is not: ${errorMessage(e)}`); } }
        onSaved(r.data.id); return r;
      }}>
      <FieldGroup title="Expense">
        <Field label="Type" required error={errors.type}><WordSelect list="expense_type" value={form.type} aria-label="Type" onChange={(type) => set({ type })} /></Field>
        {id ? <Field label="Amount" hint="To change the amount, date or account, cancel this expense and add it again"><ReadonlyValue>{inr(form.amount)}</ReadonlyValue></Field>
          : <Field label="Amount" required error={errors.amount}><MoneyInput value={form.amount} onChange={(v) => set({ amount: v })} /></Field>}
        {id ? <Field label="Date"><ReadonlyValue>{formatDate(form.expense_on)}</ReadonlyValue></Field>
          : <Field label="Date" required error={errors.expense_on}><DateInput value={form.expense_on} max={todayIso()} presets={["today", "yesterday"]} onChange={(expense_on) => set({ expense_on })} /></Field>}
        {id ? <Field label="Paid from"><ReadonlyValue>{form.account_name}</ReadonlyValue></Field>
          : <Field label="Paid from" required error={errors.account_id}><AccountSelect page="expenses" aria-label="Paid from" value={form.account_id} onChange={(account_id) => set({ account_id })} /></Field>}
        <Field label="Note" error={errors.note} className="sm:col-span-2"><Input value={form.note} maxLength={255} onChange={(e) => set({ note: e.target.value })} /></Field>
        <Field label="Bill photo" className="sm:col-span-2"><PhotoInput label={photo ? photo.name : "Take or choose a photo"} done={!!photo} onPick={setPhoto} /></Field>
      </FieldGroup>
      <FieldGroup title="More details" collapsible summary="Paid to, bill number and GST">
        <Field label="Paid to staff" error={errors.employee_id} hint="For a salary or an advance"><RecordPicker kind="staff" value={form.employee_id} clearLabel="Not to staff" placeholder="Name" onChange={(o) => set({ employee_id: o?.value ?? "" })} /></Field>
        {!form.employee_id && <Field label="Paid to" error={errors.paid_to}><Input value={form.paid_to} onChange={(e) => set({ paid_to: e.target.value })} /></Field>}
        <Field label="Bill number" error={errors.bill_no}><Input value={form.bill_no} onChange={(e) => set({ bill_no: e.target.value })} /></Field>
        <Field label="Seller's GSTIN" error={errors.gstin}><CodeInput value={form.gstin} onChange={(gstin) => set({ gstin })} length={15} kind="gstin" /></Field>
        <Field label="GST on the bill" error={errors.gst_rate} hint="Then it is in the purchase register"><PercentInput value={form.gst_rate} onChange={(gst_rate) => set({ gst_rate })} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}

async function sendPhoto(id: number, file: File) {
  const form = new FormData();
  form.append("photo", await compressImage(file).catch(() => file));
  return (await api.post<ExpenseDetail>(`/admin/expenses/${id}/photos`, form)).data;
}

export function ExpenseDetailPage() {
  const id = Number(useParams().id);
  const { canEdit } = useAuth();
  const { data: e, loading, error, setData, reload } = useRecord<ExpenseDetail>("/admin/expenses", id);
  const [busy, setBusy] = useState(false);
  const live = !!e && e.status === "posted" && canEdit("expenses");
  const add = async (file: File) => { setBusy(true); try { setData(await sendPhoto(id, file)); toast.success("Photo saved"); } catch (x) { toast.error(errorMessage(x)); } finally { setBusy(false); } };
  return (
    <RecordRoute backTo="/expenses" backLabel="Expenses">
      <RecordDrawer open onOpenChange={() => undefined} loading={loading && !e} error={error} icon={ReceiptText} title={e?.expense_no ?? "Expense"} eyebrow={e?.made_by ? `Saved by ${e.made_by}` : undefined} badge={e && <StatusBadge value={e.status} />} subtitle={e ? [e.type, e.staff_name ?? e.paid_to].filter(Boolean).join(" · ") : undefined}
        actions={live && <><Button variant="outline" onClick={async () => { if (await cancelEntry(`/admin/expenses/${id}`, "Cancel this expense?")) void reload(); }}><Ban className="h-4 w-4" /> Cancel expense</Button><Button variant="outline" asChild><Link to={`/expenses/${id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link></Button></>}
        figures={e ? [{ label: "Amount", value: inr(e.amount), sub: e.status === "cancelled" ? "Not counted" : "Counted", icon: IndianRupee }, { label: "Date", value: formatDate(e.expense_on), sub: e.type, icon: CalendarDays }, { label: "Paid from", value: e.account_name, sub: "Cash and bank", icon: Banknote }, { label: "GST inside", value: e.gst ? inr(e.gst.cgst + e.gst.sgst + e.gst.igst) : "None", sub: e.gst ? `${inr(e.gst.taxable)} before GST` : "Not on the bill", icon: Percent }] : undefined}>
        {e && <>
          {e.status === "cancelled" && <p className="rounded-lg border bg-muted px-4 py-3 text-sm">Cancelled: {e.cancel_reason}</p>}
          <DrawerSection title="Bill photo" aside={false}>
            {e.photos.length > 0 && <div className="mb-3 flex flex-wrap gap-4">{e.photos.map((p, i) => <PhotoTile key={p.id} path={`/admin/expenses/${id}/photos/${p.id}`} label={`Bill ${i + 1}`} note={formatDateTime(p.taken_at)} removed={p.removed} />)}</div>}
            {live ? <PhotoInput label="Add a photo" busy={busy} onPick={(f) => void add(f)} /> : !e.photos.length && <p className="text-sm text-muted-foreground">No photo</p>}
          </DrawerSection>
          <Facts title="Details" cols={2} items={[["Note", e.note], ["Paid to", e.staff_name ?? e.paid_to], ["Bill number", e.bill_no], ["Seller's GSTIN", e.gstin], ["GST", e.gst_rate ? `${e.gst_rate}%` : null], ...madeBy(e)]} />
        </>}
      </RecordDrawer>
    </RecordRoute>
  );
}
