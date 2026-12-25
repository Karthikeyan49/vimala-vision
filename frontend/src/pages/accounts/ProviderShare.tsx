import { useState } from "react";
import { HandCoins, IndianRupee, Percent, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { Panel } from "@/components/erp/Panel";
import { MiniTable } from "@/components/erp/MiniTable";
import { RecordPicker } from "@/components/erp/Pickers";
import { DateInput, DateRangeInput, FieldGroup, MoneyInput, PercentInput, SegmentedControl } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { askReason, confirmAction } from "@/lib/confirm";
import { formatDate, inr, monthStartIso, todayIso } from "@/lib/format";
import { cn } from "@/lib/utils";

interface Rate { id: number; percent: number; from_date: string }
interface Svc { service: string; pays_us: boolean; percent: number | null; since: string | null; rates: Rate[]; collected: number; bills: number; ours: number | null; theirs: number | null; unset: number; paid: number; received: number; to_pay: number | null }
interface Pay { id: number; service: string; direction: "paid" | "received"; amount: number; paid_on: string; account: string; reference: string; note: string; status: "posted" | "cancelled"; cancel_reason: string; by_name: string | null }
const pct = (n: number) => `${Number(n.toFixed(2))}%`;

/** How much of each recharge is ours, what each provider still gets, and what was paid. Nothing is assumed: the share is typed in. */
export default function ProviderShare() {
  const { canEdit } = useAuth(); const edit = canEdit("provider_share"); const [range, setRange] = useState({ from: monthStartIso(), to: todayIso() });
  const { data, error, reload } = useFetch<{ services: Svc[]; payments: Pay[] }>("/admin/provider-share", range); const [share, setShare] = useState<Svc | null>(null); const [pay, setPay] = useState<Svc | null>(null);
  const done = () => { setShare(null); setPay(null); void reload(); };
  const cancel = async (p: Pay) => { const reason = await askReason({ title: "Cancel this payment?", body: `${inr(p.amount)}, ${p.service}`, submit: "Cancel payment", destructive: true }); if (!reason) return; try { const r = await api.post(`/admin/provider-share/payments/${p.id}/cancel`, { reason }); toast.success(r.message); void reload(); } catch (e) { toast.error(errorMessage(e)); } };
  const missing = data?.services.filter((s) => !s.pays_us && s.percent === null).map((s) => s.service) ?? [];
  return (
    <Screen code="AC-04" title="Provider share" description="A recharge is not all ours. Type our share of each service once; every bill is then split by the share of its day.">
      <div className="space-y-5">
        <DateRangeInput presets={["month", "lastMonth", "fy"]} from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} />
        {error && <p className="text-sm text-destructive">{error}</p>}
        {missing.length > 0 && <p className="rounded-lg border border-warning/50 bg-warning/10 px-4 py-3 text-sm">Our share must be set for {missing.join(", ")}. Until then no income or profit is shown for {missing.length === 1 ? "it" : "them"}.</p>}
        <div className="grid items-start gap-5 md:grid-cols-2">
          {data?.services.map((s) => (
            <Panel key={s.service} title={s.service} icon={Percent} subtitle={s.pays_us ? "Customers pay BSNL themselves" : s.percent === null ? "Our share is not set" : `We keep ${pct(s.percent)}, ${s.service} gets ${pct(100 - s.percent)}`}
              action={edit && <>{!s.pays_us && <Button size="sm" variant={s.percent === null ? "default" : "outline"} onClick={() => setShare(s)}>{s.percent === null ? "Set our share" : "Change share"}</Button>}<Button size="sm" variant={s.percent === null && !s.pays_us ? "outline" : "default"} onClick={() => setPay(s)}>{s.pays_us ? "Money received" : "Payment"}</Button></>}>
              <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
                {(s.pays_us ? [["Received in all", inr(s.received)]] : [["Collected in these days", inr(s.collected)], ["Our share of it", s.ours === null ? null : inr(s.ours)], [`For ${s.service}`, s.theirs === null ? null : inr(s.theirs)], ["Paid to them, in all", inr(s.paid)], ...(s.received ? [["Received from them, in all", inr(s.received)]] : [])] as [string, string | null][]).map(([label, value]) => <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className={cn("mt-0.5 font-semibold tabular-nums", value === null && "font-normal text-warning")}>{value ?? "Share not set"}</dd></div>)}
              </dl>
              {!s.pays_us && <p className="flex items-center justify-between gap-3 border-t pt-3 text-sm"><span className="text-muted-foreground">{s.to_pay !== null && s.to_pay < 0 ? "Paid in advance" : "Still to pay, up to today"}</span><span className={cn("text-base font-semibold tabular-nums", s.to_pay === null && "text-sm font-normal text-warning")}>{s.to_pay === null ? `${inr(s.unset)} has no share` : inr(Math.abs(s.to_pay))}</span></p>}
              {s.rates.length > 1 && <p className="text-xs text-muted-foreground">Shares so far: {s.rates.map((r) => `${pct(r.percent)} from ${formatDate(r.from_date)}`).join(", ")}</p>}
            </Panel>
          ))}
        </div>
        {data && <Panel title="Payments" icon={HandCoins} flush><MiniTable rows={data.payments} empty="No payments to or from a provider yet" columns={[{ label: "Date", render: (p) => formatDate(p.paid_on) }, { label: "Service", render: (p) => <>{p.service}<small className="block text-xs text-muted-foreground">{[p.reference, p.note].filter(Boolean).join(" · ")}</small></> }, { label: "Account", render: (p) => p.account }, { label: "Paid", align: "right", render: (p) => (p.direction === "paid" ? inr(p.amount) : "") }, { label: "Received", align: "right", render: (p) => (p.direction === "received" ? <span className="text-success">{inr(p.amount)}</span> : "") }, { label: "", align: "right", render: (p) => (p.status === "cancelled" ? <StatusBadge value="cancelled" /> : edit ? <Button size="sm" variant="ghost" onClick={() => void cancel(p)}>Cancel</Button> : null) }]} /></Panel>}
      </div>
      {share && <ShareDialog svc={share} onClose={() => setShare(null)} onSaved={done} />}
      {pay && <PayDialog svc={pay} onClose={() => setPay(null)} onSaved={done} />}
    </Screen>
  );
}

function ShareDialog({ svc, onClose, onSaved }: { svc: Svc; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ percent: "", from_date: svc.percent === null ? "" : todayIso() }); const [errors, setErrors] = useState<Record<string, string>>({}); const n = Number(form.percent);
  const remove = async (r: Rate) => { if (!(await confirmAction({ title: `Remove ${pct(r.percent)} from ${formatDate(r.from_date)}?`, body: "Bills of those days are split by the share before it, or have no share.", confirmLabel: "Remove", destructive: true }))) return; try { const x = await api.delete(`/admin/provider-share/${r.id}`); toast.success(x.message); onSaved(); } catch (e) { toast.error(errorMessage(e)); } };
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Our share of ${svc.service}`} submitLabel="Save share" size="md" onFieldErrors={setErrors} onSubmit={async ({ idempotencyKey, confirmed }) => { setErrors({}); const r = await api.post("/admin/provider-share", { ...form, service: svc.service, confirm: confirmed }, { idempotencyKey }); onSaved(); return r; }}>
      <FieldGroup>
        <Field label="Our share" required error={errors.percent} hint={form.percent && n >= 0 && n <= 100 ? `Of ₹100 we keep ${inr(n)} and ${svc.service} gets ${inr(100 - n)}` : "What we keep of each recharge"}><PercentInput value={form.percent} onChange={(percent) => setForm({ ...form, percent })} /></Field>
        <Field label="From" required error={errors.from_date} hint="The day this share starts. For old bills choose an earlier day."><DateInput value={form.from_date} onChange={(from_date) => setForm({ ...form, from_date })} /></Field>
      </FieldGroup>
      {svc.rates.length > 0 && <MiniTable rows={svc.rates} columns={[{ label: "From", render: (r) => formatDate(r.from_date) }, { label: "Our share", align: "right", render: (r) => pct(r.percent) }, { label: "", align: "right", render: (r) => <Button type="button" size="icon" variant="ghost" aria-label={`Remove ${pct(r.percent)}`} onClick={() => void remove(r)}><Trash2 className="h-4 w-4" /></Button> }]} />}
    </FormDialog>
  );
}

function PayDialog({ svc, onClose, onSaved }: { svc: Svc; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ direction: svc.pays_us ? "received" : "paid", amount: svc.to_pay && svc.to_pay > 0 ? String(svc.to_pay) : "", paid_on: todayIso(), account_id: "", reference: "", note: "" }); const [errors, setErrors] = useState<Record<string, string>>({}); const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={svc.pays_us ? `Money from ${svc.service}` : `Payment, ${svc.service}`} submitLabel="Save payment" size="md" onFieldErrors={setErrors} onSubmit={async ({ idempotencyKey, confirmed }) => { setErrors({}); const r = await api.post("/admin/provider-share/payments", { ...form, service: svc.service, confirm: confirmed }, { idempotencyKey }); onSaved(); return r; }}>
      <FieldGroup>
        {!svc.pays_us && <Field label="Direction" required className="sm:col-span-2"><SegmentedControl ariaLabel="Direction" value={form.direction} onChange={(direction) => set({ direction })} options={[{ value: "paid", label: `Paid to ${svc.service}`, icon: IndianRupee }, { value: "received", label: `Received from ${svc.service}` }]} /></Field>}
        <Field label="Amount" required error={errors.amount}><MoneyInput autoFocus value={form.amount} onChange={(amount) => set({ amount })} /></Field>
        <Field label="Date" required error={errors.paid_on}><DateInput value={form.paid_on} max={todayIso()} onChange={(paid_on) => set({ paid_on })} presets={["today", "yesterday"]} /></Field>
        <Field label={form.direction === "paid" ? "Paid from" : "Received into"} required error={errors.account_id}><RecordPicker kind="account" create={false} value={form.account_id} onChange={(o) => set({ account_id: String(o?.value ?? "") })} /></Field>
        <Field label="Reference" error={errors.reference}><Input value={form.reference} onChange={(e) => set({ reference: e.target.value })} /></Field>
        <Field label="Note" className="sm:col-span-2"><Input value={form.note} onChange={(e) => set({ note: e.target.value })} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}
