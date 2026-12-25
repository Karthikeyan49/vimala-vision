import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { HandCoins, IndianRupee, Percent } from "lucide-react";
import { FormDialog } from "@/components/erp/FormDialog";
import { MiniTable } from "@/components/erp/MiniTable";
import { FigureRow, Screen, TabbedList } from "@/components/erp/Screen";
import { DateInput, DateRangeInput, FieldGroup, MoneyInput, MonthInput, PercentInput, SegmentedControl } from "@/components/forms";
import { monthLabel } from "@/components/forms/inputs";
import { Field } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { ListTabs } from "@/components/list/ListTabs";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { formatDate, inr, monthStartIso, todayIso } from "@/lib/format";
import { serviceOptions, useService, type ServiceName } from "@/lib/service";
import { AccountSelect, Notice, cancelEntry } from "./shared";

interface Row { service: ServiceName; percent: number | null; percent_from: string | null; share_missing: boolean; collected: number; bills: number; ours: number | null; theirs: number | null; online: number; online_count: number; online_ours: number | null; paid: number; received: number; owed: number | null }
interface Share { id: number; service: ServiceName; percent: number; starts_on: string; note: string; status: "posted" | "cancelled"; cancel_reason: string; made_by: string | null }
interface Data { month: string; from: string; to: string; rows: Row[]; no_service: number; not_set: ServiceName[]; shares: Share[] }
interface Payment { id: number; service: ServiceName; direction: "in" | "out"; amount: number; paid_on: string; account_name: string; reference: string; note: string; status: "posted" | "cancelled"; cancel_reason: string; made_by: string | null }
type Open = { kind: "share"; service: ServiceName | "" } | { kind: "pay"; service: ServiceName | ""; way: "in" | "out"; amount: number | null } | null;

export const thisMonth = () => todayIso().slice(0, 7);
const Unknown = () => <span className="text-warning">Set the share</span>;
const sum = (rows: Row[], f: (r: Row) => number | null) => rows.some((r) => f(r) === null) ? null : rows.reduce((t, r) => t + (f(r) ?? 0), 0);

/** Our part of each recharge, and what each provider is still to be paid. */
export default function ProviderShare() {
  const { canEdit } = useAuth(); const edit = canEdit("provider_share"); const service = useService();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") ?? "services"; const month = params.get("month") ?? thisMonth();
  const go = (p: Record<string, string>) => setParams((old) => { const next = new URLSearchParams(p.tab ? "" : old); if (p.tab && old.get("month")) next.set("month", old.get("month")!); Object.entries(p).forEach(([k, v]) => next.set(k, v)); return next; }, { replace: true });
  const { data, error, reload } = useFetch<Data>("/admin/provider-share", { month });
  const [open, setOpen] = useState<Open>(null); const [round, setRound] = useState(0);
  const saved = () => { setOpen(null); setRound((n) => n + 1); void reload(); };
  const rows = (data?.rows ?? []).filter((r) => !service || r.service === service);
  const missing = rows.filter((r) => r.share_missing).map((r) => r.service);
  const shares = (data?.shares ?? []).filter((s) => !service || s.service === service);
  return (
    <Screen code="AC-04" title="Provider share" description="We keep a part of each recharge; the rest belongs to the provider. For a recharge we collected, we pay the provider their part. When the customer paid the provider online, the provider owes us our part. A new share starts on its own day and leaves the days before it alone."
      actions={<>{edit && <Button onClick={() => setOpen({ kind: "pay", service, way: "out", amount: null })}><IndianRupee className="h-4 w-4" /> Pay provider</Button>}
        <ListExport<Row> rows={rows} spec={{ key: "provider-share", title: `Provider share ${monthLabel(month)}`, columns: [["service", "Service", (r) => r.service], ["percent", "Our share %", (r) => r.percent], ["collected", "Collected", (r) => r.collected], ["ours", "Our share", (r) => r.ours], ["theirs", "To pay provider", (r) => r.theirs], ["online", "Paid online by customers", (r) => r.online], ["online_ours", "Our share of online", (r) => r.online_ours], ["paid", "Paid to provider", (r) => r.paid], ["received", "Received from provider", (r) => r.received], ["owed", "Balance at the end (minus: they owe us)", (r) => r.owed]] }}>
          {edit && <><DropdownMenuItem onClick={() => setOpen({ kind: "share", service })}><Percent className="h-4 w-4" /> Set our share</DropdownMenuItem><DropdownMenuItem onClick={() => setOpen({ kind: "pay", service, way: "in", amount: null })}><HandCoins className="h-4 w-4" /> Received from provider</DropdownMenuItem></>}
        </ListExport></>}>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {missing.length > 0 && <Notice title={`Set our share for ${missing.join(", ")} first`} action={edit && <Button size="sm" onClick={() => setOpen({ kind: "share", service: missing[0] })}>Set the share</Button>}>Until then the split, the amount to pay and the profit are not worked out. No figure is assumed.</Notice>}
      {!!data?.no_service && <Notice title={`${inr(data.no_service)} was collected with no service on the bill`}>It cannot be split. Correct the bill.</Notice>}
      <TabbedList>
        <ListTabs ariaLabel="View" value={tab} onValueChange={(v) => go({ tab: v })} tabs={[{ value: "services", label: "By service" }, { value: "payments", label: "Payments" }, { value: "shares", label: "Shares", count: shares.filter((s) => s.status === "posted").length }]} />
        {tab === "payments" ? <Payments key={round} edit={edit} onChanged={() => void reload()} />
          : tab === "shares" ? (
            <section data-list-card="" className="rounded-xl border bg-card p-4 shadow-sm">
              <MiniTable<Share> rows={shares} empty="No share is set yet" columns={[
                { label: "Service", render: (s) => <span className="font-medium text-foreground">{s.service}</span> }, { label: "Our share", align: "right", render: (s) => `${s.percent}%` }, { label: "From", render: (s) => formatDate(s.starts_on) },
                { label: "Note", render: (s) => <>{s.note || "—"}{s.status === "cancelled" && <small className="block text-xs text-muted-foreground">Cancelled: {s.cancel_reason}</small>}</> }, { label: "Set by", render: (s) => s.made_by ?? "—" }, { label: "Status", render: (s) => <StatusBadge value={s.status} /> },
                { label: "", render: (s) => edit && s.status === "posted" ? <Button size="sm" variant="outline" onClick={async () => { if (await cancelEntry(`/admin/provider-share/shares/${s.id}`, `Cancel ${s.percent}% for ${s.service}?`)) saved(); }}>Cancel</Button> : null },
              ]} />
              {edit && <Button className="mt-4" variant="outline" onClick={() => setOpen({ kind: "share", service })}><Percent className="h-4 w-4" /> Set our share</Button>}
            </section>
          ) : (
            <section data-list-card="" className="space-y-4 rounded-xl border bg-card p-4 shadow-sm">
              <MonthInput value={month} onChange={(m) => go({ month: m })} />
              <FigureRow items={[["Collected", (r: Row) => r.collected], ["Our share", (r: Row) => r.ours !== null && r.online_ours !== null ? r.ours + r.online_ours : null], ["To pay for this month", (r: Row) => r.theirs], ["Paid this month", (r: Row) => r.paid]].map(([label, f]) => { const v = data ? sum(rows, f as (r: Row) => number | null) : null; return { label: label as string, value: v === null ? (data ? "Not known yet" : "…") : inr(v), tone: v === null && data ? "warn" as const : "default" as const }; })} />
              <MiniTable<Row> rows={rows} columns={[
                { label: "Service", render: (r) => <><span className="font-medium text-foreground">{r.service}</span><small className="block text-xs text-muted-foreground">{r.percent === null ? "No share set" : r.percent_from! > data!.from ? `Our share ${r.percent}% from ${formatDate(r.percent_from)}` : `Our share ${r.percent}%`}</small></> },
                { label: "Collected", align: "right", render: (r) => <>{inr(r.collected)}<small className="block text-xs text-muted-foreground">{r.bills} bill{r.bills === 1 ? "" : "s"}</small></> },
                { label: "Our share", align: "right", render: (r) => r.ours === null ? <Unknown /> : inr(r.ours) }, { label: "To pay provider", align: "right", render: (r) => r.theirs === null ? <Unknown /> : inr(r.theirs) },
                { label: "Paid online by customers", align: "right", render: (r) => r.online ? <>{inr(r.online)}<small className="block text-xs text-muted-foreground">{r.online_ours === null ? "Share not set" : `Our share ${inr(r.online_ours)}`}</small></> : "—" },
                { label: "Paid to provider", align: "right", render: (r) => <>{inr(r.paid)}{r.received > 0 && <small className="block text-xs text-muted-foreground">{inr(r.received)} received</small>}</> },
                { label: `Balance on ${formatDate(data?.to)}`, align: "right", render: (r) => r.owed === null ? <Unknown /> : r.owed < 0 ? <span className="text-success">{inr(-r.owed)}<small className="block text-xs">{r.service} owes us</small></span> : <span className={r.owed > 0 ? "font-medium text-warning" : ""}>{inr(r.owed)}{r.owed > 0 && <small className="block text-xs">to pay</small>}</span> },
                { label: "", render: (r) => !edit ? null : r.percent === null ? <Button size="sm" variant="outline" onClick={() => setOpen({ kind: "share", service: r.service })}>Set share</Button> : r.owed ? <Button size="sm" variant="outline" onClick={() => setOpen({ kind: "pay", service: r.service, way: r.owed! < 0 ? "in" : "out", amount: Math.abs(r.owed!) })}>{r.owed < 0 ? "Receive" : "Pay"}</Button> : null },
              ]} />
            </section>
          )}
      </TabbedList>
      {open?.kind === "share" && <ShareDialog service={open.service} onClose={() => setOpen(null)} onSaved={saved} />}
      {open?.kind === "pay" && <PayDialog {...open} onClose={() => setOpen(null)} onSaved={saved} />}
    </Screen>
  );
}

const fetchPayments = listFetcher<Payment, { posted: number; cancelled: number }>("/admin/provider-share/payments");

function Payments({ edit, onChanged }: { edit: boolean; onChanged: () => void }) {
  const list = useServerList(fetchPayments, { defaultSort: "date", defaultDir: "desc", filterKeys: ["status", "from", "to"], defaultFilters: { status: "all" } });
  return (
    <ListShell list={list} searchPlaceholder="Reference, note or provider…" itemLabel="payments" empty="No payments to or from providers" rowLabel={(p) => `${p.service} ${formatDate(p.paid_on)}`}
      mainFilter={<DateRangeInput from={list.filters.from} to={list.filters.to} presets={["month", "lastMonth"]} onChange={(from, to) => list.setFilters({ from, to })} />}
      rowActions={edit ? (p) => p.status === "posted" ? <DropdownMenuItem onClick={async () => { if (await cancelEntry(`/admin/provider-share/payments/${p.id}`, "Cancel this payment?")) { list.reload(); onChanged(); } }}>Cancel payment</DropdownMenuItem> : null : undefined}
      columns={[
        { key: "date", label: "Date", sortKey: "date", render: (p) => formatDate(p.paid_on) }, { key: "service", label: "Provider", sortKey: "service", render: (p) => <span className="font-medium text-foreground">{p.service}</span> },
        { key: "way", label: "Payment", render: (p) => <>{p.direction === "out" ? "Paid to provider" : "Received from provider"}{p.status === "cancelled" && <small className="block text-xs text-muted-foreground">Cancelled: {p.cancel_reason}</small>}</> },
        { key: "account", label: "Account", render: (p) => p.account_name }, { key: "ref", label: "Reference", render: (p) => <>{p.reference || "—"}{p.note && <small className="block text-xs text-muted-foreground">{p.note}</small>}</> },
        { key: "status", label: "Status", render: (p) => <StatusBadge value={p.status} /> }, { key: "amount", label: "Amount", sortKey: "amount", align: "right", render: (p) => <span className={p.status === "cancelled" ? "text-muted-foreground line-through" : "font-medium"}>{inr(p.amount)}</span> },
      ]} />
  );
}

function ShareDialog({ service, onClose, onSaved }: { service: ServiceName | ""; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ service, percent: "", starts_on: monthStartIso(), note: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Set our share" description="The part of each recharge that is ours. Ask the provider or see their invoice; do not guess." submitLabel="Save share" size="md" onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey, confirmed }) => { setErrors({}); const r = await api.post("/admin/provider-share/shares", { ...form, confirm: confirmed }, { idempotencyKey }); onSaved(); return r; }}>
      <FieldGroup>
        <Field label="Service" required error={errors.service} className="sm:col-span-2"><SegmentedControl ariaLabel="Service" value={form.service || null} onChange={(s) => set({ service: s })} options={serviceOptions} /></Field>
        <Field label="Our share" required error={errors.percent} hint={Number(form.percent) > 0 && Number(form.percent) <= 100 ? `Of ₹100.00 we keep ${inr(form.percent)} and pay ${inr(100 - Number(form.percent))}` : "Per cent of the recharge"}><PercentInput value={form.percent} onChange={(percent) => set({ percent })} /></Field>
        <Field label="From" required error={errors.starts_on} hint="Recharges from this day on"><DateInput value={form.starts_on} onChange={(starts_on) => set({ starts_on })} /></Field>
        <Field label="Note" className="sm:col-span-2"><Input value={form.note} onChange={(e) => set({ note: e.target.value })} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}

function PayDialog({ service, way, amount, onClose, onSaved }: { service: ServiceName | ""; way: "in" | "out"; amount: number | null; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ service, direction: way, amount: amount ? String(amount) : "", paid_on: todayIso(), account_id: "", reference: "", note: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  const out = form.direction === "out";
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={out ? "Pay provider" : "Received from provider"} submitLabel="Save payment" size="md" onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey, confirmed }) => { setErrors({}); const r = await api.post("/admin/provider-share/payments", { ...form, confirm: confirmed }, { idempotencyKey }); onSaved(); return r; }}>
      <FieldGroup>
        <Field label="Provider" required error={errors.service} className="sm:col-span-2"><SegmentedControl ariaLabel="Provider" value={form.service || null} onChange={(s) => set({ service: s })} options={serviceOptions} /></Field>
        <Field label="Amount" required error={errors.amount}><MoneyInput value={form.amount} onChange={(a) => set({ amount: a })} /></Field>
        <Field label="Date" required error={errors.paid_on}><DateInput value={form.paid_on} max={todayIso()} presets={["today", "yesterday"]} onChange={(paid_on) => set({ paid_on })} /></Field>
        <Field label={out ? "Paid from" : "Received in"} required error={errors.account_id}><AccountSelect page="provider-share" aria-label={out ? "Paid from" : "Received in"} value={form.account_id} onChange={(account_id) => set({ account_id })} /></Field>
        <Field label="Reference"><Input value={form.reference} onChange={(e) => set({ reference: e.target.value })} /></Field>
        <Field label="Note" className="sm:col-span-2"><Input value={form.note} onChange={(e) => set({ note: e.target.value })} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}
