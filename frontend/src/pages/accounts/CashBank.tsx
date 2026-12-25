import { useState } from "react";
import { ArrowLeftRight, Banknote, Landmark, Pencil, Plus, Settings2, UserCog } from "lucide-react";
import { FormDialog } from "@/components/erp/FormDialog";
import { FigureRow, Screen } from "@/components/erp/Screen";
import { MiniTable } from "@/components/erp/MiniTable";
import { DateInput, DateRangeInput, FieldGroup, MoneyInput, SegmentedControl, SwitchRow } from "@/components/forms";
import { Field, NativeSelect } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { formatDate, inr, monthStartIso, todayIso } from "@/lib/format";
import { cn } from "@/lib/utils";
import { AccountSelect, Notice, cancelEntry, recordUrl } from "./shared";

interface Account { id: number; name: string; kind: "cash" | "bank"; opening_balance: number; opening_on: string | null; is_active: boolean; begun: boolean; opening: number; money_in: number; money_out: number; closing: number }
interface Line { id: number; src: string; record_id: number; date: string; account_id: number; account: string; kind_name: string; ref: string; party: string; note: string; method: string; money_in: number | null; money_out: number | null; balance: number }
interface Total { opening: number; money_in: number; money_out: number; closing: number }
interface Summary { from: string; to: string; accounts: Account[]; total: Total; with_staff: { id: number; name: string; bills: number; amount: number }[] }

const fetchBook = listFetcher<Line, Summary>("/admin/cash-bank");
const KINDS = [["collection", "Customer bills"], ["sale", "Item sales"], ["dues", "Customer dues"], ["income", "Other income"], ["expense", "Expenses"], ["supplier", "Supplier payments"], ["provider", "Provider payments"], ["transfer", "Money moved"]].map(([value, label]) => ({ value, label }));
type Open = { kind: "move" } | { kind: "methods" } | { kind: "staff" } | { kind: "account"; account?: Account } | null;

export default function CashBank() {
  const { canEdit } = useAuth();
  const list = useServerList(fetchBook, { defaultSort: "date", defaultDir: "desc", filterKeys: ["account_id", "kind", "from", "to"], defaultFilters: { from: monthStartIso(), to: todayIso() }, byService: false });
  const [open, setOpen] = useState<Open>(null);
  const edit = canEdit("cash_bank"); const s = list.summary;
  const chosen = s?.accounts.find((a) => String(a.id) === list.filters.account_id);
  const held = s?.with_staff.reduce((t, x) => t + x.amount, 0) ?? 0;
  const noOpening = (s?.accounts ?? []).filter((a) => a.is_active && !a.opening_on);
  const saved = () => { setOpen(null); list.reload(); };
  return (
    <Screen code="AC-01" title="Cash and bank" description="Every rupee that came in or went out, for the cash box and each bank account. The lines come from the bills, expenses and payments themselves; nothing is typed twice. Cash that a technician still holds comes in on the day the office receives it."
      actions={<>{edit && <Button onClick={() => setOpen({ kind: "move" })}><ArrowLeftRight className="h-4 w-4" /> Move money</Button>}
        <ListExport list={list} spec={{ key: "cash-bank", title: chosen ? `Cash and bank, ${chosen.name}` : "Cash and bank", columns: [["date", "Date", (l) => formatDate(l.date)], ["entry", "Entry", (l) => l.kind_name], ["ref", "Number", (l) => l.ref], ["party", "Name", (l) => l.party], ["note", "Note", (l) => l.note], ["account", "Account", (l) => l.account], ["in", "Money in", (l) => l.money_in], ["out", "Money out", (l) => l.money_out], ["balance", "Balance", (l) => l.balance]] }}>
          {edit && <>
            {(s?.accounts ?? []).map((a) => <DropdownMenuItem key={a.id} onClick={() => setOpen({ kind: "account", account: a })}><Pencil className="h-4 w-4" /> Edit {a.name}</DropdownMenuItem>)}
            <DropdownMenuItem onClick={() => setOpen({ kind: "account" })}><Plus className="h-4 w-4" /> Add account</DropdownMenuItem>
            <DropdownMenuItem onClick={() => setOpen({ kind: "methods" })}><Settings2 className="h-4 w-4" /> Where money goes</DropdownMenuItem>
          </>}
        </ListExport></>}>
      {edit && noOpening.length > 0 && <Notice title="Set the opening balance first" action={<Button size="sm" variant="outline" onClick={() => setOpen({ kind: "account", account: noOpening[0] })}>Set {noOpening[0].name}</Button>}>{noOpening.map((a) => a.name).join(" and ")} {noOpening.length === 1 ? "starts" : "start"} from ₹0.00 until then, so the balance is not the real one yet.</Notice>}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {(s?.accounts ?? []).filter((a) => a.is_active || a.closing).map((a) => (
          <AccountCard key={a.id} icon={a.kind === "cash" ? Banknote : Landmark} title={a.name} value={a.closing} on={chosen?.id === a.id} note={a.begun ? `On ${formatDate(s!.to)}` : `Starts on ${formatDate(a.opening_on)}`} onClick={() => list.setFilter("account_id", chosen?.id === a.id ? "" : String(a.id))} />
        ))}
        {s && <AccountCard icon={UserCog} title="Cash with staff" value={held} note="Not in the office yet" onClick={() => setOpen({ kind: "staff" })} />}
      </div>
      {s && <FigureRow items={(() => { const t: Total = chosen ?? s.total; return [{ label: "Opening balance", value: inr(t.opening), sub: formatDate(s.from) }, { label: "Money in", value: inr(t.money_in) }, { label: "Money out", value: inr(t.money_out) }, { label: "Closing balance", value: inr(t.closing), sub: formatDate(s.to), tone: t.closing < 0 ? "warn" as const : "default" as const }]; })()} />}
      <ListShell list={list} searchPlaceholder="Number, name or note…" itemLabel="entries" empty="No money moved in these days" rowLabel={(l) => l.ref || l.kind_name} rowHref={(l) => recordUrl(l.src, l.record_id)}
        mainFilter={<><NativeSelect aria-label="Account" value={list.filters.account_id} placeholder="All accounts" onChange={(v) => list.setFilter("account_id", v)} options={(s?.accounts ?? []).map((a) => ({ value: a.id, label: a.name }))} />
          <DateRangeInput from={list.filters.from} to={list.filters.to} presets={["month", "lastMonth"]} onChange={(from, to) => list.setFilters({ from, to })} /></>}
        moreFilters={<NativeSelect aria-label="Entry" value={list.filters.kind} placeholder="All entries" onChange={(v) => list.setFilter("kind", v)} options={KINDS} />}
        rowActions={edit ? (l) => l.src === "transfer" ? <DropdownMenuItem onClick={async () => { if (await cancelEntry(`/admin/cash-bank/transfers/${l.record_id}`, "Cancel this move?")) list.reload(); }}>Cancel entry</DropdownMenuItem> : null : undefined}
        columns={[
          { key: "date", label: "Date", sortKey: "date", render: (l) => <span className="whitespace-nowrap">{formatDate(l.date)}</span> },
          { key: "entry", label: "Entry", render: (l) => <><span className="font-medium text-foreground">{l.kind_name}</span><small className="block text-xs text-muted-foreground">{[l.ref, l.method].filter(Boolean).join(" · ")}</small></> },
          { key: "party", label: "Name", render: (l) => <>{l.party || "—"}{l.note && <small className="block text-xs text-muted-foreground">{l.note}</small>}</> },
          { key: "account", label: "Account", minor: true, render: (l) => l.account },
          { key: "in", label: "Money in", align: "right", render: (l) => l.money_in !== null ? <span className="text-success">{inr(l.money_in)}</span> : "" }, { key: "out", label: "Money out", align: "right", render: (l) => l.money_out !== null ? inr(l.money_out) : "" },
          { key: "balance", label: "Balance", align: "right", render: (l) => <span className={cn("font-medium", l.balance < 0 && "text-warning")}>{inr(l.balance)}</span> },
        ]} />
      {open?.kind === "move" && <MoveDialog onClose={() => setOpen(null)} onSaved={saved} />}
      {open?.kind === "account" && <AccountDialog account={open.account} onClose={() => setOpen(null)} onSaved={saved} />}
      {open?.kind === "methods" && <MethodsDialog onClose={() => setOpen(null)} onSaved={saved} />}
      {open?.kind === "staff" && s && <FormDialog open onOpenChange={(o) => !o && setOpen(null)} title="Cash with staff" description="Collected from customers and not received by the office yet. It is received on the page Cash handover." submitLabel="Close" size="sm" onSubmit={async () => null}>
        <MiniTable rows={s.with_staff} empty="No cash with staff" columns={[{ label: "Name", render: (x) => x.name }, { label: "Bills", align: "right", render: (x) => x.bills }, { label: "Cash", align: "right", render: (x) => inr(x.amount) }]} />
      </FormDialog>}
    </Screen>
  );
}

function AccountCard({ icon: Icon, title, value, note, on, onClick }: { icon: typeof Banknote; title: string; value: number; note: string; on?: boolean; onClick: () => void }) {
  return (
    <button type="button" data-stat-card="" aria-pressed={on} onClick={onClick} className={cn("flex min-w-0 cursor-pointer flex-col rounded-xl border bg-card p-4 text-left transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", on && "border-primary ring-1 ring-primary")}>
      <span className="flex w-full items-center justify-between gap-3"><span className="truncate text-sm font-medium text-muted-foreground">{title}</span><span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><Icon className="h-[1.1rem] w-[1.1rem]" aria-hidden /></span></span>
      <span className={cn("mt-1 break-words text-xl font-semibold tabular-nums sm:text-2xl", value < 0 ? "text-warning" : "text-card-foreground")}>{inr(value)}</span>
      <span className="mt-0.5 text-xs text-muted-foreground">{note}</span>
    </button>
  );
}

function MoveDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ from_account_id: "", to_account_id: "", amount: "", moved_on: todayIso(), note: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Move money" description="Cash put in the bank, or taken from it. It is neither income nor an expense." submitLabel="Save" size="md" onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = await api.post("/admin/cash-bank/transfers", form, { idempotencyKey }); onSaved(); return r; }}>
      <FieldGroup>
        <Field label="From" required error={errors.from_account_id}><AccountSelect page="cash-bank" aria-label="From" value={form.from_account_id} exclude={form.to_account_id} onChange={(from_account_id) => set({ from_account_id })} /></Field>
        <Field label="To" required error={errors.to_account_id}><AccountSelect page="cash-bank" aria-label="To" value={form.to_account_id} exclude={form.from_account_id} onChange={(to_account_id) => set({ to_account_id })} /></Field>
        <Field label="Amount" required error={errors.amount}><MoneyInput value={form.amount} onChange={(amount) => set({ amount })} /></Field>
        <Field label="Date" required error={errors.moved_on}><DateInput value={form.moved_on} onChange={(moved_on) => set({ moved_on })} max={todayIso()} presets={["today", "yesterday"]} /></Field>
        <Field label="Note" className="sm:col-span-2"><Input value={form.note} onChange={(e) => set({ note: e.target.value })} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}

function AccountDialog({ account, onClose, onSaved }: { account?: Account; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ name: account?.name ?? "", kind: account?.kind ?? "bank" as "cash" | "bank", opening_balance: account && account.opening_on ? String(account.opening_balance) : "", opening_on: account?.opening_on ?? "", is_active: account?.is_active ?? true });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={account ? `Edit ${account.name}` : "New account"} submitLabel="Save account" size="md" onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = account ? await api.put(`/admin/cash-bank/accounts/${account.id}`, form, { idempotencyKey }) : await api.post("/admin/cash-bank/accounts", form, { idempotencyKey }); onSaved(); return r; }}>
      <FieldGroup>
        {!account && <Field label="Kind" required error={errors.kind} className="sm:col-span-2"><SegmentedControl ariaLabel="Kind" value={form.kind} onChange={(kind) => set({ kind })} options={[{ value: "bank", label: "Bank" }, { value: "cash", label: "Cash" }]} /></Field>}
        <Field label="Name" required error={errors.name} className="sm:col-span-2"><Input value={form.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="Opening balance" error={errors.opening_balance} hint="What was in it at the start of that day"><MoneyInput allowNegative value={form.opening_balance} onChange={(opening_balance) => set({ opening_balance })} /></Field>
        <Field label="From" required={!!Number(form.opening_balance)} error={errors.opening_on} hint="Entries before this day are not counted here"><DateInput value={form.opening_on} max={todayIso()} onChange={(opening_on) => set({ opening_on })} /></Field>
        {account && <div className="sm:col-span-2"><SwitchRow label="In use" checked={form.is_active} onChange={(is_active) => set({ is_active })} />{errors.is_active && <p className="mt-1 text-xs text-destructive">{errors.is_active}</p>}</div>}
      </FieldGroup>
    </FormDialog>
  );
}

interface Setup { accounts: { id: number; name: string; is_active: boolean }[]; methods: { method: string; name: string; account_id: number | null; history: { starts_on: string; account: string }[] }[] }

/** Bills and sales say only "Cash" or "Google Pay". Here it is said which account that is. */
function MethodsDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { data, error } = useFetch<Setup>("/admin/cash-bank/setup");
  const [form, setForm] = useState<Record<string, string>>({ starts_on: monthStartIso() });
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Where money goes" description="A bill says only Cash or Google Pay. Choose the account each of them goes to." submitLabel="Save" size="md" disabled={!data} onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey, confirmed }) => { setErrors({}); const r = await api.put("/admin/cash-bank/methods", { ...Object.fromEntries((data?.methods ?? []).map((m) => [m.method, form[m.method] ?? m.account_id])), starts_on: form.starts_on, confirm: confirmed }, { idempotencyKey }); onSaved(); return r; }}>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <FieldGroup>
        {(data?.methods ?? []).map((m) => <Field key={m.method} label={m.method === "other" ? "When nobody said how" : m.name} error={errors[m.method]}><NativeSelect aria-label={m.name} value={form[m.method] ?? m.account_id} onChange={(v) => setForm((f) => ({ ...f, [m.method]: v }))} options={(data?.accounts ?? []).filter((a) => a.is_active).map((a) => ({ value: a.id, label: a.name }))} /></Field>)}
        <Field label="From" required error={errors.starts_on} hint="The days before it stay as they are"><DateInput value={form.starts_on} onChange={(starts_on) => setForm((f) => ({ ...f, starts_on }))} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}
