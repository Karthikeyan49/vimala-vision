import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeftRight, Banknote, Landmark, Pencil, Plus, UserCog } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { FigureRow } from "@/components/erp/FigureRow";
import { FormDialog } from "@/components/erp/FormDialog";
import { RecordPicker } from "@/components/erp/Pickers";
import { DateInput, DateRangeInput, FieldGroup, MoneyInput, SegmentedControl, SwitchRow } from "@/components/forms";
import { Field, NativeSelect } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { askReason } from "@/lib/confirm";
import { formatDate, inr, monthStartIso, todayIso } from "@/lib/format";
import { cn } from "@/lib/utils";

interface Entry { id: number; entry_on: string; account: string; direction: "in" | "out"; amount: number; source: string; source_word: string; source_id: number | null; ref: string; party: string; note: string; is_reversal: boolean; reversed: boolean; by_name: string | null }
export interface Account { id: number; name: string; kind: "cash" | "bank"; opening: number; opening_on: string | null; is_active: boolean; balance: number }
interface Sum { accounts: Account[]; book: { opening: number; in: number; out: number; closing: number }; with_staff: number }
const fetchBook = listFetcher<Entry, Sum>("/admin/cash-bank");
const SOURCES = [["collection", "Collection"], ["handover", "Cash handover"], ["expense", "Expense"], ["income", "Other income"], ["provider", "Provider share"], ["supplier_payment", "Supplier payment"], ["sale_payment", "Sale"], ["dues", "Customer dues"], ["transfer", "Transfer"]].map(([value, label]) => ({ value, label }));
/** The page that explains a line of the book. */
const pageOf = (e: Entry) => ({ collection: `/collections/${e.source_id}`, handover: `/cash-handover/${e.source_id}`, expense: `/expenses/${e.source_id}`, income: `/other-income/${e.source_id}`, provider: "/provider-share", supplier_payment: "/supplier-payments?tab=payments" })[e.source] ?? null;

/** One book for all money. Bills, handovers, expenses and payments write themselves into it. */
export default function CashBank() {
  const { canEdit } = useAuth(); const edit = canEdit("cash_bank"); const navigate = useNavigate();
  const list = useServerList(fetchBook, { defaultSort: "date", defaultDir: "desc", filterKeys: ["account_id", "from", "to", "source", "direction"], defaultFilters: { from: monthStartIso(), to: todayIso() }, byService: false });
  const [dialog, setDialog] = useState<"transfer" | "new" | Account | null>(null); const s = list.summary; const chosen = Number(list.filters.account_id) || 0;
  const saved = () => { setDialog(null); list.reload(); };
  const cancel = async (e: Entry) => { const reason = await askReason({ title: "Cancel this transfer?", body: `${inr(e.amount)}, ${e.party}. Both accounts are put back.`, submit: "Cancel transfer", destructive: true }); if (!reason) return; try { const r = await api.post(`/admin/cash-bank/transfer/${e.source_id}/cancel`, { reason }); toast.success(r.message); list.reload(); } catch (x) { toast.error(errorMessage(x)); } };
  return (
    <Screen code="AC-01" title="Cash and bank" description="All money in and out. Bills, cash handovers, expenses and payments write themselves here. A cancelled one is answered with an opposite line on the day it is cancelled."
      actions={<>{edit && <Button onClick={() => setDialog("transfer")}><ArrowLeftRight className="h-4 w-4" /> Transfer</Button>}
        <ListExport list={list} spec={{ key: "cash-bank", title: "Cash and bank", columns: [["date", "Date", (e) => formatDate(e.entry_on)], ["account", "Account", (e) => e.account], ["what", "Entry", (e) => e.source_word], ["ref", "Number", (e) => e.ref], ["party", "Name", (e) => e.party], ["note", "Note", (e) => e.note], ["in", "In", (e) => (e.direction === "in" ? e.amount : null)], ["out", "Out", (e) => (e.direction === "out" ? e.amount : null)], ["by", "By", (e) => e.by_name]] }}>{edit && <DropdownMenuItem onSelect={() => setDialog("new")}><Plus className="h-4 w-4" /> Add account</DropdownMenuItem>}</ListExport></>}>
      <div className="space-y-5">
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Accounts">
          {s?.accounts.filter((a) => a.is_active || a.balance !== 0).map((a) => { const Icon = a.kind === "cash" ? Banknote : Landmark; const on = chosen === a.id; return (
            <li key={a.id} className={cn("relative flex items-center gap-3 rounded-xl border bg-card p-4 shadow-sm", on && "border-primary ring-1 ring-primary")}>
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><Icon className="h-5 w-5" /></span>
              <button type="button" aria-pressed={on} onClick={() => list.setFilter("account_id", on ? "" : String(a.id))} className="min-w-0 flex-1 cursor-pointer text-left after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring"><span className="block truncate text-xs text-muted-foreground">{a.name}{!a.is_active && ", not in use"}</span><span className={cn("block text-lg font-semibold tabular-nums", a.balance < 0 && "text-destructive")}>{inr(a.balance)}</span></button>
              {edit && <Button size="icon" variant="ghost" className="relative z-10" aria-label={`Edit ${a.name}`} onClick={() => setDialog(a)}><Pencil className="h-4 w-4" /></Button>}
            </li>); })}
          {!!s && s.with_staff > 0 && <li className="flex items-center gap-3 rounded-xl border border-dashed bg-card p-4"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-warning/10 text-warning"><UserCog className="h-5 w-5" /></span><span><span className="block text-xs text-muted-foreground">Cash with staff, not here yet</span><span className="block text-lg font-semibold tabular-nums">{inr(s.with_staff)}</span></span></li>}
        </ul>
        {s && <FigureRow items={[{ label: `Opening, ${formatDate(list.filters.from)}`, value: inr(s.book.opening) }, { label: "In", value: inr(s.book.in), tone: "good" }, { label: "Out", value: inr(s.book.out) }, { label: `Closing, ${formatDate(list.filters.to)}`, value: inr(s.book.closing) }]} />}
        <ListShell list={list} searchPlaceholder="Name, number or note…" itemLabel="entries" empty="No money moved in these days" rowLabel={(e) => `${e.source_word} ${e.ref}`} rowHref={pageOf}
          mainFilter={<DateRangeInput presets={["today", "month", "lastMonth"]} from={list.filters.from} to={list.filters.to} onChange={(a, b) => { list.setFilter("from", a); list.setFilter("to", b); }} />}
          moreFilters={<><Field label="Entry"><NativeSelect value={list.filters.source} placeholder="All" onChange={(v) => list.setFilter("source", v)} options={SOURCES} /></Field><Field label="In or out"><NativeSelect value={list.filters.direction} placeholder="Both" onChange={(v) => list.setFilter("direction", v)} options={[{ value: "in", label: "In" }, { value: "out", label: "Out" }]} /></Field></>}
          columns={[
            { key: "date", label: "Date", sortKey: "date", render: (e) => formatDate(e.entry_on) },
            { key: "party", label: "Name", sortKey: "party", render: (e) => <><span className="font-medium text-foreground">{e.party || e.source_word}</span><small className="block text-xs text-muted-foreground">{[e.source_word, e.ref, e.note].filter(Boolean).join(" · ")}</small></> },
            { key: "account", label: "Account", render: (e) => e.account },
            { key: "in", label: "In", align: "right", render: (e) => (e.direction === "in" ? <span className="text-success">{inr(e.amount)}</span> : "") }, { key: "out", label: "Out", align: "right", render: (e) => (e.direction === "out" ? inr(e.amount) : "") },
            { key: "state", label: "", render: (e) => (e.reversed || e.is_reversal ? <StatusBadge value="cancelled" /> : edit && e.source === "transfer" ? <Button size="sm" variant="ghost" onClick={(x) => { x.stopPropagation(); void cancel(e); }}>Cancel</Button> : null) },
          ]} />
      </div>
      {dialog === "transfer" && <TransferDialog onClose={() => setDialog(null)} onSaved={saved} onPage={() => navigate("/cash-bank")} />}
      {dialog && dialog !== "transfer" && <AccountDialog account={dialog === "new" ? undefined : dialog} onClose={() => setDialog(null)} onSaved={saved} />}
    </Screen>
  );
}

function TransferDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void; onPage: () => void }) {
  const [form, setForm] = useState({ from_id: "", to_id: "", amount: "", entry_on: todayIso(), note: "" }); const [errors, setErrors] = useState<Record<string, string>>({}); const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Transfer" description="Cash taken to the bank, or money moved between banks" submitLabel="Save transfer" size="md" onFieldErrors={setErrors} onSubmit={async ({ idempotencyKey, confirmed }) => { setErrors({}); const r = await api.post("/admin/cash-bank/transfer", { ...form, confirm: confirmed }, { idempotencyKey }); onSaved(); return r; }}>
      <FieldGroup>
        <Field label="From" required error={errors.from_id}><RecordPicker kind="account" create={false} value={form.from_id} onChange={(o) => set({ from_id: String(o?.value ?? "") })} /></Field>
        <Field label="To" required error={errors.to_id}><RecordPicker kind="account" create={false} value={form.to_id} onChange={(o) => set({ to_id: String(o?.value ?? "") })} /></Field>
        <Field label="Amount" required error={errors.amount}><MoneyInput value={form.amount} onChange={(amount) => set({ amount })} /></Field>
        <Field label="Date" required error={errors.entry_on}><DateInput value={form.entry_on} max={todayIso()} onChange={(entry_on) => set({ entry_on })} presets={["today", "yesterday"]} /></Field>
        <Field label="Note" className="sm:col-span-2"><Input value={form.note} onChange={(e) => set({ note: e.target.value })} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}

function AccountDialog({ account, onClose, onSaved }: { account?: Account; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ name: account?.name ?? "", kind: (account?.kind ?? "bank") as string, opening: account?.opening ? String(account.opening) : "", opening_on: account?.opening_on ?? "", is_active: account?.is_active ?? true });
  const [errors, setErrors] = useState<Record<string, string>>({}); const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={account ? `Edit ${account.name}` : "New account"} submitLabel="Save account" size="md" onFieldErrors={setErrors} onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = account ? await api.put(`/admin/cash-bank/accounts/${account.id}`, form, { idempotencyKey }) : await api.post("/admin/cash-bank/accounts", form, { idempotencyKey }); onSaved(); return r; }}>
      <FieldGroup>
        <Field label="Name" required error={errors.name} className={account ? "sm:col-span-2" : undefined}><Input value={form.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        {!account && <Field label="Kind" required error={errors.kind}><SegmentedControl ariaLabel="Kind" value={form.kind} onChange={(kind) => set({ kind })} options={[{ value: "cash", label: "Cash" }, { value: "bank", label: "Bank" }]} /></Field>}
        <Field label="Opening balance" error={errors.opening} hint="Counted cash, or the bank statement"><MoneyInput value={form.opening} allowNegative={form.kind === "bank"} onChange={(opening) => set({ opening })} /></Field>
        <Field label="On the morning of" error={errors.opening_on} hint="Lines before this day are not counted again"><DateInput value={form.opening_on} max={todayIso()} onChange={(opening_on) => set({ opening_on })} /></Field>
        {account && <div className="sm:col-span-2"><SwitchRow label="In use" checked={form.is_active} onChange={(is_active) => set({ is_active })} />{errors.is_active && <p className="mt-1 text-sm text-destructive">{errors.is_active}</p>}</div>}
      </FieldGroup>
    </FormDialog>
  );
}
