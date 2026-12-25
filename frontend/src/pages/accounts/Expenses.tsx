import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { CalendarDays, FilePlus2, FileText, Plus, ReceiptText, UserRound, Wallet } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { DrawerSection, Facts, RecordDrawer } from "@/components/erp/RecordDrawer";
import { RecordRoute } from "@/components/erp/recordSurface";
import { FormPage } from "@/components/erp/FormPage";
import { FormSummary } from "@/components/erp/FormSections";
import { PhotoInput, PhotoTile } from "@/components/erp/PhotoTile";
import { RecordPicker, WordSelect } from "@/components/erp/Pickers";
import { DateInput, DateRangeInput, FieldGroup, MoneyInput } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useRecord } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { askReason } from "@/lib/confirm";
import { formatDate, formatDateTime, inr, todayIso } from "@/lib/format";
import { compressImage } from "@/lib/image";

interface Row { id: number; no: string; type: string; amount: number; on: string; account_id: number; account: string; who: string; note: string; status: "posted" | "cancelled"; cancel_reason: string; by_name: string | null; created_at: string; gst_amount?: number; gstin?: string; bill_no?: string; employee_id?: number | null; staff?: string | null; photo_id?: number | null }
interface Sum { total: number; by_type: { type: string; amount: number; count: number }[] }
/** Expenses and other income are the same page in two directions. */
const KIND = {
  expense: { api: "/admin/expenses", url: "/expenses", module: "expenses", code: "AC-02", title: "Expenses", one: "expense", icon: ReceiptText, list: "expense_type", who: "Paid to", account: "Paid from", about: "What the office spends: salary, rent, fuel and more. Items for the store go through a purchase order." },
  income: { api: "/admin/other-income", url: "/other-income", module: "other_income", code: "AC-03", title: "Other income", one: "other income", icon: FilePlus2, list: "income_type", who: "Received from", account: "Received into", about: "Money that is not a recharge, an installation or a sale: scrap, repairs, commission and more." },
} as const;
type Kind = keyof typeof KIND;
const fetchers = { expense: listFetcher<Row, Sum>(KIND.expense.api), income: listFetcher<Row, Sum>(KIND.income.api) };

function MoneyList({ kind }: { kind: Kind }) {
  const k = KIND[kind]; const { canEdit } = useAuth(); const list = useServerList(fetchers[kind], { defaultSort: "date", defaultDir: "desc", filterKeys: ["type", "from", "to", "account_id"], byService: false });
  return (
    <Screen code={k.code} title={k.title} description={k.about}
      actions={<>{canEdit(k.module) && <Button asChild><Link to={`${k.url}/new`}><Plus className="h-4 w-4" /> Add {k.one}</Link></Button>}
        <ListExport list={list} spec={{ key: k.module, title: k.title, columns: [["no", "Number", (x) => x.no], ["date", "Date", (x) => formatDate(x.on)], ["type", "Type", (x) => x.type], ["who", k.who, (x) => x.who], ["amount", "Amount", (x) => (x.status === "posted" ? x.amount : 0)], ...(kind === "expense" ? [["gst", "GST in it", (x: Row) => x.gst_amount ?? 0] as [string, string, (x: Row) => number], ["bill", "Bill number", (x: Row) => x.bill_no ?? ""] as [string, string, (x: Row) => string]] : []), ["account", k.account, (x) => x.account], ["note", "Note", (x) => x.note], ["status", "Status", (x) => (x.status === "posted" ? "" : "Cancelled")]] }} /></>}>
      <ListShell list={list} rowHref={(x) => `${k.url}/${x.id}`} searchPlaceholder={`Number, ${k.who.toLowerCase()} or note…`} itemLabel={k.title.toLowerCase()} empty={`No ${k.title.toLowerCase()} yet`} rowLabel={(x) => x.no}
        mainFilter={<WordSelect list={k.list} value={list.filters.type} onChange={(v) => list.setFilter("type", v)} placeholder="All types" clearable aria-label="Type" />}
        moreFilters={<><Field label="Dates"><DateRangeInput from={list.filters.from} to={list.filters.to} onChange={(a, b) => { list.setFilter("from", a); list.setFilter("to", b); }} /></Field><Field label={k.account}><RecordPicker kind="account" create={false} value={list.filters.account_id} clearLabel="All accounts" onChange={(o) => list.setFilter("account_id", String(o?.value ?? ""))} /></Field></>}
        columns={[
          { key: "no", label: "Number", sortKey: "number", render: (x) => <span className="whitespace-nowrap"><span className="font-medium text-foreground">{x.no}</span></span> }, { key: "date", label: "Date", sortKey: "date", render: (x) => formatDate(x.on) },
          { key: "type", label: "Type", sortKey: "type", render: (x) => x.type }, { key: "who", label: k.who, sortKey: "who", render: (x) => <>{x.who || "—"}{x.note && <small className="block max-w-64 truncate text-xs text-muted-foreground">{x.note}</small>}</> },
          { key: "account", label: k.account, minor: true, render: (x) => x.account }, { key: "amount", label: "Amount", sortKey: "amount", align: "right", render: (x) => (x.status === "cancelled" ? <><s className="text-muted-foreground">{inr(x.amount)}</s><small className="block text-xs text-destructive">Cancelled</small></> : inr(x.amount)) },
        ]} />
      {list.summary && list.summary.total > 0 && <p className="mt-3 text-right text-sm text-muted-foreground">Total of these, without cancelled ones: <span className="font-semibold text-foreground">{inr(list.summary.total)}</span></p>}
    </Screen>
  );
}

function MoneyForm({ kind }: { kind: Kind }) {
  const k = KIND[kind]; const navigate = useNavigate(); const [errors, setErrors] = useState<Record<string, string>>({}); const [account, setAccount] = useState(""); const [photo, setPhoto] = useState<File | null>(null);
  const [form, setForm] = useState({ type: "", amount: "", on: todayIso(), account_id: "", who: "", note: "", gst_amount: "", gstin: "", bill_no: "", employee_id: null as number | null }); const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  return (
    <FormPage title={`New ${k.one}`} icon={k.icon} backTo={k.url} backLabel={k.title} submitLabel={`Save ${k.one}`} onCancel={() => navigate(k.url)} onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey, confirmed }) => {
        setErrors({}); const r = await api.post<Row>(k.api, { ...form, confirm: confirmed }, { idempotencyKey });
        // The expense is saved by now. A photo that fails is said, and can be added on its page.
        if (photo) try { await sendPhoto(r.data.id, photo); } catch (e) { toast.error(`The photo was not saved: ${errorMessage(e)}`); }
        setTimeout(() => navigate(`${k.url}/${r.data.id}`, { replace: true }), 0); return r;
      }}
      summary={<FormSummary rows={[{ label: "Type", value: form.type || "—" }, { label: "Date", value: formatDate(form.on) }, { label: k.account, value: account || "—" }, ...(Number(form.gst_amount) > 0 ? [{ label: "GST in it", value: inr(form.gst_amount) }] : []), { label: "Amount", value: inr(form.amount || 0), strong: true }]} />}>
      <FieldGroup title={kind === "expense" ? "Expense" : "Income"}>
        <Field label="Type" required error={errors.type}><WordSelect list={k.list} value={form.type} onChange={(type) => set({ type })} /></Field>
        <Field label="Amount" required error={errors.amount}><MoneyInput value={form.amount} onChange={(amount) => set({ amount })} /></Field>
        <Field label="Date" required error={errors.on}><DateInput value={form.on} max={todayIso()} onChange={(on) => set({ on })} presets={["today", "yesterday"]} /></Field>
        <Field label={k.account} required error={errors.account_id}><RecordPicker kind="account" create={false} value={form.account_id} onChange={(o) => { set({ account_id: String(o?.value ?? "") }); setAccount(o?.label ?? ""); }} /></Field>
        <Field label={k.who} error={errors.who}><Input value={form.who} onChange={(e) => set({ who: e.target.value })} /></Field>
        {kind === "expense" && <Field label="Staff" error={errors.employee_id} hint="For a salary or an advance"><RecordPicker kind="staff" value={form.employee_id} clearLabel={form.employee_id ? "Nobody" : undefined} placeholder="Nobody" onChange={(o) => set({ employee_id: o ? Number(o.value) : null })} /></Field>}
        <Field label="Note" className="sm:col-span-2"><Textarea rows={2} value={form.note} onChange={(e) => set({ note: e.target.value })} /></Field>
      </FieldGroup>
      {kind === "expense" && <FieldGroup title="Bill" hint="With the GST filled in, it comes into the purchase register">
        <Field label="Bill number" error={errors.bill_no}><Input value={form.bill_no} onChange={(e) => set({ bill_no: e.target.value })} /></Field>
        <Field label="GST in the amount" error={errors.gst_amount} hint="As the bill says"><MoneyInput value={form.gst_amount} onChange={(gst_amount) => set({ gst_amount })} /></Field>
        <Field label="Their GSTIN" error={errors.gstin}><Input value={form.gstin} maxLength={15} onChange={(e) => set({ gstin: e.target.value.toUpperCase() })} placeholder="33ABCDE1234F1Z5" /></Field>
        <Field label="Bill photo"><PhotoInput label={photo ? "Bill photo" : "Add a photo of the bill"} done={!!photo} camera={false} onPick={setPhoto} /></Field>
      </FieldGroup>}
    </FormPage>
  );
}

async function sendPhoto(id: number, file: File) { const body = new FormData(); body.append("photo", await compressImage(file)); return api.post<Row>(`/admin/expenses/${id}/photo`, body); }

function MoneyPage({ kind }: { kind: Kind }) {
  const k = KIND[kind]; const id = Number(useParams().id); const { canEdit } = useAuth(); const { data: x, loading, error, setData } = useRecord<Row>(k.api, id); const [busy, setBusy] = useState(false); const edit = canEdit(k.module) && x?.status === "posted";
  const cancel = async () => { const reason = await askReason({ title: `Cancel ${x?.no}?`, body: `${inr(x?.amount ?? 0)} goes back in the cash and bank book. The entry stays in the list as cancelled.`, submit: `Cancel ${k.one}`, destructive: true }); if (!reason) return; try { const r = await api.post<Row>(`${k.api}/${id}/cancel`, { reason }); setData(r.data); toast.success(r.message); } catch (e) { toast.error(errorMessage(e)); } };
  const add = async (f: File) => { setBusy(true); try { const r = await sendPhoto(id, f); setData(r.data); toast.success(r.message); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); } };
  return (
    <RecordRoute backTo={k.url} backLabel={k.title}>
      <RecordDrawer open onOpenChange={() => undefined} loading={loading && !x} error={error} icon={k.icon} title={x?.type ?? k.title} eyebrow={x?.no} badge={x?.status === "cancelled" && <StatusBadge value="cancelled" />} subtitle={x?.who}
        facts={x ? [{ icon: CalendarDays, label: "Date", value: formatDate(x.on) }, { icon: Wallet, label: k.account, value: x.account }, { icon: UserRound, label: kind === "expense" && x.staff ? "Staff" : k.who, value: x.staff ?? x.who }, { icon: FileText, label: kind === "expense" ? "Bill number" : "Written by", value: kind === "expense" ? x.bill_no : x.by_name }] : undefined}
        actions={edit && <Button variant="outline" onClick={() => void cancel()}>Cancel {k.one}</Button>}
        figures={x ? [{ label: "Amount", value: inr(x.amount), sub: x.status === "cancelled" ? "Cancelled" : x.type, icon: Wallet }, kind === "expense" ? { label: "GST in it", value: inr(x.gst_amount ?? 0), sub: x.gstin || "No GSTIN" } : { label: "Type", value: x.type, sub: x.no }, { label: "Date", value: formatDate(x.on), sub: x.by_name ? `By ${x.by_name}` : "" }, { label: k.account, value: x.account, sub: "Cash and bank" }] : undefined}>
        {x && <>
          {x.status === "cancelled" && <p className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm">Cancelled: {x.cancel_reason}</p>}
          {kind === "expense" && <DrawerSection title="Bill photo" aside={false}><div className="flex flex-wrap items-start gap-4">{x.photo_id && <PhotoTile key={x.photo_id} path={`/admin/expenses/${id}/photo/${x.photo_id}`} label="Bill" note={x.bill_no} />}{edit && <PhotoInput label={x.photo_id ? "Take another" : "Add a photo of the bill"} busy={busy} camera={false} onPick={(f) => void add(f)} />}{!x.photo_id && !edit && <p className="text-sm text-muted-foreground">No photo</p>}</div></DrawerSection>}
          <Facts title="Details" cols={2} items={[[k.who, x.who], ["Note", x.note], ["Written by", x.by_name], ["Saved on", formatDateTime(x.created_at)]]} />
        </>}
      </RecordDrawer>
    </RecordRoute>
  );
}

export default function Expenses() { return <MoneyList kind="expense" />; }
export function ExpenseForm() { return <MoneyForm kind="expense" />; }
export function ExpensePage() { return <MoneyPage kind="expense" />; }
export function OtherIncome() { return <MoneyList kind="income" />; }
export function IncomeForm() { return <MoneyForm kind="income" />; }
export function IncomePage() { return <MoneyPage kind="income" />; }
