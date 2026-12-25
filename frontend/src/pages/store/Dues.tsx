import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { HandCoins, IndianRupee, Phone, UsersRound } from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { DrawerSection, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { FormDialog } from "@/components/erp/FormDialog";
import { RecordRoute } from "@/components/erp/recordSurface";
import { DateInput, FieldGroup, MoneyInput, SegmentedControl } from "@/components/forms";
import { Field, NativeSelect } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useRecord } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { formatDate, inr, todayIso } from "@/lib/format";
import { PAY_METHODS } from "./Suppliers";
import type { CustomerDueRow, CustomerLedger } from "@/types/mptv/sales";

const fetchDues = listFetcher<CustomerDueRow>("/admin/operator-dues");
const KIND: Record<string, string> = { sale: "Sale", settlement: "Payment", adjustment: "Correction", cash_in_lieu: "Paid instead of an item" };

/** What customers owe for things they bought. Unpaid recharges are on Due and expired. */
export default function CustomerDues() {
  const list = useServerList(fetchDues, { defaultSort: "balance", defaultDir: "desc", filterKeys: ["outstanding"], defaultFilters: { outstanding: "1" }, byService: false });
  return (
    <Screen code="SR-12" title="Customer dues" description="What customers still owe for items they bought. Unpaid recharges are on the page Due and expired."
      actions={<ListExport list={list} spec={{ key: "customer-dues", title: "Customer dues", columns: [["code", "Code", (c) => c.operator_code], ["name", "Customer", (c) => c.name], ["phone", "Mobile", (c) => c.phone], ["last", "Last entry", (c) => formatDate(c.last_entry)], ["balance", "Owes", (c) => c.balance]] }} />}>
      <ListShell list={list} rowHref={(c) => `/sales/dues/${c.id}`} searchPlaceholder="Customer name or code…" itemLabel="customers" empty="No customer owes anything" rowLabel={(c) => c.name}
        mainFilter={<NativeSelect aria-label="Show" value={list.filters.outstanding} onChange={(v) => list.setFilter("outstanding", v)} options={[{ value: "1", label: "With a balance" }, { value: "all", label: "Everybody" }]} />}
        columns={[{ key: "name", label: "Customer", sortKey: "name", render: (c) => <><span className="font-medium text-foreground">{c.name}</span><small className="block text-xs text-muted-foreground">{c.operator_code}</small></> }, { key: "phone", label: "Mobile", render: (c) => c.phone || "—" }, { key: "last", label: "Last entry", sortKey: "last_entry", render: (c) => formatDate(c.last_entry) }, { key: "balance", label: "Owes", sortKey: "balance", align: "right", render: (c) => <span className={c.balance > 0 ? "font-medium text-warning" : ""}>{inr(c.balance)}</span> }]} />
    </Screen>
  );
}

export function CustomerDuesDetail() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const { canEdit, modules } = useAuth();
  const { data: d, loading, error, setData } = useRecord<CustomerLedger>("/admin/operator-dues", id);
  const [open, setOpen] = useState(false);
  const last = d?.entries[d.entries.length - 1];
  const sum = (k: string) => (d?.entries ?? []).filter((e) => e.kind === k).reduce((n, e) => n + e.amount, 0);
  return (
    <RecordRoute backTo="/sales/dues" backLabel="Customer dues">
      <RecordDrawer open onOpenChange={() => undefined} loading={loading && !d} error={error} icon={HandCoins} title={d?.operator.name ?? "Customer"} eyebrow={d?.operator.operator_code} subtitle="Account for items bought"
        facts={d ? [{ icon: UsersRound, label: "Customer", value: d.operator.name, href: !modules || modules.includes("customers") ? `/customers/${id}` : undefined }, { icon: Phone, label: "Mobile", value: d.operator.phone, href: d.operator.phone ? `tel:${d.operator.phone}` : undefined }] : undefined}
        actions={d && canEdit("operator_dues") && <Button onClick={() => setOpen(true)}><IndianRupee className="h-4 w-4" /> Add entry</Button>}
        figures={d ? [{ label: "Owes", value: inr(d.balance), tone: d.balance > 0 ? "warn" : "default", sub: d.balance > 0 ? "Not paid yet" : "Nothing to pay" }, { label: "Bought on credit", value: inr(sum("sale")), sub: "In all" }, { label: "Paid", value: inr(-sum("settlement")), sub: "In all" }, { label: "Last entry", value: last ? formatDate(last.entry_date) : "None yet", sub: last ? KIND[last.kind] : "" }] : undefined}>
        {d && <DrawerSection title="Entries" aside={false}><MiniTable rows={[...d.entries].reverse()} empty="No entries yet" onRowClick={(e) => { if (e.sale_id) navigate(`/sales/${e.sale_id}`); }} columns={[{ label: "Date", render: (e) => formatDate(e.entry_date) }, { label: "Entry", render: (e) => <>{KIND[e.kind] ?? e.kind}<small className="block text-xs text-muted-foreground">{[e.sale_code, e.reference, e.notes].filter(Boolean).join(" · ")}</small></> }, { label: "Amount", align: "right", render: (e) => <span className={e.amount < 0 ? "text-success" : ""}>{inr(e.amount)}</span> }, { label: "Owes", align: "right", render: (e) => inr(e.balance_after) }]} /></DrawerSection>}
      </RecordDrawer>
      {open && d && <EntryDialog id={id} balance={d.balance} onClose={() => setOpen(false)} onSaved={setData} />}
    </RecordRoute>
  );
}

function EntryDialog({ id, balance, onClose, onSaved }: { id: number; balance: number; onClose: () => void; onSaved: (d: CustomerLedger) => void }) {
  const [form, setForm] = useState({ kind: "settlement" as "settlement" | "adjustment", amount: balance > 0 ? String(balance) : "", entry_date: todayIso(), method: "Cash" as string, reference: "", notes: "" });
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Add entry" submitLabel="Save entry" size="md" onSubmit={async ({ idempotencyKey }) => { const r = await api.post<CustomerLedger>(`/admin/operator-dues/${id}/entries`, { ...form, amount: Number(form.amount) }, { idempotencyKey }); onSaved(r.data); return { ...r, message: "Entry saved" }; }}>
      <FieldGroup><Field label="Entry" required className="sm:col-span-2"><SegmentedControl ariaLabel="Entry" value={form.kind} onChange={(kind) => set({ kind })} options={[{ value: "settlement", label: "Payment" }, { value: "adjustment", label: "Correction" }]} /></Field>
        <Field label="Amount" required hint={form.kind === "adjustment" ? "Minus makes the balance smaller" : undefined}><MoneyInput autoFocus value={form.amount} allowNegative={form.kind === "adjustment"} onChange={(amount) => set({ amount })} /></Field><Field label="Date" required><DateInput value={form.entry_date} onChange={(entry_date) => set({ entry_date })} max={todayIso()} /></Field>
        {form.kind === "settlement" && <Field label="Paid by" required className="sm:col-span-2"><SegmentedControl ariaLabel="Paid by" value={form.method} onChange={(method) => set({ method })} options={[...PAY_METHODS]} /></Field>}
        <Field label="Reference"><Input value={form.reference} onChange={(e) => set({ reference: e.target.value })} /></Field><Field label="Note" required={form.kind === "adjustment"}><Input value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Field></FieldGroup>
    </FormDialog>
  );
}
