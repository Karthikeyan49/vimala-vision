import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { CalendarClock, CalendarPlus, CheckCircle2, Globe, IndianRupee, PhoneCall, PhoneOff, Send } from "lucide-react";
import { Screen, TabbedList } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { RecordPicker, StaffPair } from "@/components/erp/Pickers";
import { DateInput, SegmentedControl } from "@/components/forms";
import { Field, NativeSelect } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { ListTabs } from "@/components/list/ListTabs";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { daysBetween, formatDate, formatWhen, inr, todayIso } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ConnectionState } from "@/types/vv";

type Result = "online" | "send" | "later" | "next_month" | "not_reachable";
export interface PaidMonth { id: number; plan_name: string; period_start: string; period_end: string; due: string; left: number }
export interface DueRow { id: number; customer_id: number; name: string; phone: string; phone2: string; service: string; user_ref: string | null; plan_name: string; amount: number; plan_end: string; state: ConnectionState; hub_name: string | null; has_location: boolean; unpaid_months: number; unpaid: number;
  /** "Pay later": the first promised day, and how much is due by now. */
  later_on: string | null; later_due: number; collection_ticket: number | null; recharge_ticket: number | null; paid: PaidMonth | null; call: { result: Result; reason: string; by: string; at: string; ticket_id: number | null } | null }
const RESULTS: { value: Result; label: string; hint: string; icon: typeof Globe }[] = [
  { value: "online", label: "Will pay online", hint: "Checked with the next upload", icon: Globe }, { value: "send", label: "Send someone", hint: "Makes a collection ticket", icon: Send },
  { value: "later", label: "Will pay on a day", hint: "Recharge now, the month stays unpaid", icon: CalendarClock }, { value: "next_month", label: "Will pay next month", hint: "Recharge now, paid with the next one", icon: CalendarPlus }, { value: "not_reachable", label: "Not reachable", hint: "Call again later", icon: PhoneOff },
];
const said = (r: Result) => RESULTS.find((x) => x.value === r)?.label ?? r;
const fetchDue = listFetcher<DueRow, { counts: Record<string, number> }>("/admin/recharge-due");
const TABS = [["calls", "Call list"], ["recharge", "Recharge today"], ["later", "Pay later"], ["ending", "Ending soon"], ["expired", "Expired"], ["unpaid", "Unpaid months"]] as const;
const late = (d: string) => { const n = daysBetween(d, todayIso()) ?? 0; return n > 0 ? `${n} day${n === 1 ? "" : "s"} late` : n === 0 ? "Today" : `In ${-n} days`; };
const ends = (d: string) => { const n = daysBetween(todayIso(), d) ?? 0; return n === 0 ? "Today" : n === 1 ? "Tomorrow" : n === -1 ? "Yesterday" : n > 0 ? `In ${n} days` : `${-n} days ago`; };

/** The call list of the morning, what is paid and has to be recharged today, and everybody who is due or expired. */
export default function Due() {
  const { canEdit } = useAuth();
  const navigate = useNavigate();
  const list = useServerList(fetchDue, { defaultSort: "plan_end", filterKeys: ["tab", "hub_id", "call", "ends"], tabKeys: ["tab"], defaultFilters: { tab: "calls" } });
  const [call, setCall] = useState<DueRow | null>(null);
  const [done, setDone] = useState<DueRow | null>(null);
  const tab = list.filters.tab;
  const c = list.summary?.counts; const n = (k: string) => c?.[k] ?? 0;
  const edit = canEdit("recharge_due"); const collect = canEdit("collections");
  return (
    <Screen code="RC-01" title="Due and expired" description="Call list: plans that end today or tomorrow, those that ended yesterday, and everybody who promised to pay by today. Recharge today: paid already, only the portal is left. BSNL customers pay online themselves and are not here."
      subtitle={c ? (n("to_call") ? `${n("to_call")} still to call today` : "Everybody on the call list is called") : undefined}
      actions={<ListExport list={list} spec={{ key: "due", title: "Due and expired", columns: [["name", "Customer", (r) => r.name], ["phone", "Mobile", (r) => r.phone], ["service", "Service", (r) => r.service], ["ref", "User ID", (r) => r.user_ref], ["area", "Area", (r) => r.hub_name], ["end", "Plan ends", (r) => formatDate(r.plan_end)], ["amount", "Amount", (r) => r.amount], ["unpaid", "Unpaid before", (r) => r.unpaid], ["later", "Promised for", (r) => formatDate(r.later_on)], ["paid", "Paid, to recharge on", (r) => formatDate(r.paid?.due)], ["call", "Call", (r) => (r.call ? said(r.call.result) : "")], ["reason", "Reason", (r) => r.call?.reason]] }} />}>
      <TabbedList>
        <ListTabs ariaLabel="Due and expired" value={list.filters.tab} onValueChange={(v) => list.setFilter("tab", v)} tabs={TABS.map(([value, label]) => ({ value, label, count: n(value), badgeTone: ["recharge", "later"].includes(value) && n(value) ? "danger" : "default" }))} />
        <ListShell list={list} searchPlaceholder="Name, mobile or user ID…" itemLabel="customers" empty={tab === "recharge" ? "Nothing to recharge today" : tab === "later" ? "Nobody promised to pay by today" : "Nobody here"} rowLabel={(r) => r.name} rowHref={(r) => `/customers/${r.customer_id}`}
          mainFilter={<RecordPicker kind="area" aria-label="Area" value={list.filters.hub_id} clearLabel="All areas" onChange={(o) => list.setFilter("hub_id", o?.value ?? "")} />}
          moreFilters={<><Field label="Plan ends"><NativeSelect value={list.filters.ends} placeholder="Any day" onChange={(v) => list.setFilter("ends", v)} options={[{ value: "today", label: "Today" }, { value: "tomorrow", label: "Tomorrow" }, { value: "yesterday", label: "Yesterday" }]} /></Field><Field label="Call"><NativeSelect value={list.filters.call} placeholder="All" onChange={(v) => list.setFilter("call", v)} options={[{ value: "none", label: "Not called yet" }, ...RESULTS.map((r) => ({ value: r.value, label: r.label }))]} /></Field></>}
          rowActions={edit || collect ? (r) => <>{edit && r.paid && <DropdownMenuItem onSelect={() => setDone(r)}><CheckCircle2 className="h-4 w-4" /> Mark as recharged</DropdownMenuItem>}{edit && <DropdownMenuItem onSelect={() => setCall(r)}><PhoneCall className="h-4 w-4" /> Write down the call</DropdownMenuItem>}{collect && <DropdownMenuItem onSelect={() => navigate(`/collections/new?connection=${r.id}`)}><IndianRupee className="h-4 w-4" /> Collect payment</DropdownMenuItem>}</> : undefined}
          columns={[
            { key: "name", label: "Customer", sortKey: "name", render: (r) => <><span className="font-medium text-foreground">{r.name}</span><small className="block text-xs text-muted-foreground">{r.service} {r.user_ref}</small></> },
            { key: "phone", label: "Mobile", render: (r) => <a href={`tel:${r.phone}`} onClick={(e) => e.stopPropagation()} className="whitespace-nowrap font-medium text-primary hover:underline">{r.phone}</a> }, { key: "area", label: "Area", sortKey: "area", minor: true, render: (r) => r.hub_name ?? "—" },
            ...(tab === "recharge" ? [
              { key: "due", label: "Recharge on", sortKey: "due", render: (r: DueRow) => r.paid && <span className="whitespace-nowrap">{formatDate(r.paid.due)}<small className={cn("block text-xs", r.paid.due < todayIso() ? "text-destructive" : "text-muted-foreground")}>{late(r.paid.due)}</small></span> },
              { key: "for", label: "Paid for", render: (r: DueRow) => r.paid && <><span className="whitespace-nowrap">{formatDate(r.paid.period_start)}</span> to <span className="whitespace-nowrap">{formatDate(r.paid.period_end)}</span><small className="block text-xs text-muted-foreground">{r.paid.plan_name || r.plan_name}</small></> },
              { key: "paid", label: "Status", render: (r: DueRow) => (r.paid && r.paid.left > 0 ? <><StatusBadge value="part" /><small className="mt-0.5 block text-xs text-warning">{inr(r.paid.left)} still to collect</small></> : <StatusBadge value="paid" label="Paid already" />) },
              { key: "do", label: "", render: (r: DueRow) => edit && <Button size="sm" onClick={(e) => { e.stopPropagation(); setDone(r); }}><CheckCircle2 className="h-3.5 w-3.5" /> Recharged</Button> },
            ] : [
            ...(tab === "later" ? [{ key: "later", label: "Promised for", sortKey: "later", render: (r: DueRow) => r.later_on && <span className="whitespace-nowrap">{formatDate(r.later_on)}<small className={cn("block text-xs", r.later_on < todayIso() ? "text-destructive" : "text-muted-foreground")}>{late(r.later_on)}</small></span> }] : []),
            { key: "end", label: "Plan ends", sortKey: tab === "later" ? undefined : "plan_end", render: (r: DueRow) => <span className="whitespace-nowrap">{formatDate(r.plan_end)}<small className={cn("block text-xs", (daysBetween(todayIso(), r.plan_end) ?? 0) < 0 ? "text-destructive" : "text-muted-foreground")}>{ends(r.plan_end)}</small></span> },
            tab === "later" || tab === "unpaid" ? { key: "unpaid", label: "To collect", align: "right" as const, render: (r: DueRow) => <><span className="font-medium">{inr(r.unpaid)}</span><small className="block text-xs text-muted-foreground">{r.unpaid_months} month{r.unpaid_months === 1 ? "" : "s"}{tab === "unpaid" && r.later_on ? `, promised for ${formatDate(r.later_on)}` : ""}</small></> }
              : { key: "amount", label: "Amount", sortKey: "amount", align: "right" as const, render: (r: DueRow) => <>{inr(r.amount)}{r.unpaid > 0 && <small className="block text-xs text-warning">{r.unpaid_months} unpaid, {inr(r.unpaid)}{r.later_due > 0 ? ", promised by today" : ""}</small>}</> },
            { key: "call", label: "Call", render: (r: DueRow) => (r.call ? <><StatusBadge value={r.call.result === "not_reachable" ? "pending" : ["next_month", "later"].includes(r.call.result) ? "later" : "assigned"} label={said(r.call.result)} /><small className="mt-0.5 block text-xs text-muted-foreground">{[r.call.reason, formatWhen(r.call.at)].filter(Boolean).join(" · ")}</small>{r.call.ticket_id && <Link onClick={(e) => e.stopPropagation()} className="text-xs text-primary hover:underline" to={`/tickets/${r.call.ticket_id}`}>Open ticket</Link>}</>
 : r.recharge_ticket ? <Link onClick={(e) => e.stopPropagation()} className="text-sm text-primary hover:underline" to={`/tickets/${r.recharge_ticket}`}>Recharge asked for</Link> : r.collection_ticket ? <Link onClick={(e) => e.stopPropagation()} className="text-sm text-primary hover:underline" to={`/tickets/${r.collection_ticket}`}>Somebody is collecting</Link>
              : edit ? <Button size="sm" variant="outline" onClick={(e) => { e.stopPropagation(); setCall(r); }}><PhoneCall className="h-3.5 w-3.5" /> Call</Button> : <span className="text-muted-foreground">Not called</span>) },
            ]),
          ]} />
      </TabbedList>
      {call && <CallDialog row={call} onClose={() => setCall(null)} onSaved={() => list.reload()} />}
      {done?.paid && <RechargedDialog connectionId={done.id} name={`${done.name}, ${done.service} ${done.user_ref ?? ""}`} month={done.paid} onClose={() => setDone(null)} onSaved={() => list.reload()} />}
    </Screen>
  );
}

/** What the customer said. */
export function CallDialog({ row, onClose, onSaved }: { row: Pick<DueRow, "id" | "name" | "phone" | "phone2" | "plan_end" | "amount" | "unpaid" | "state">; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ result: "" as Result | "", reason: "", staff: [] as number[], due_on: todayIso(), pay_on: "", recharged: true });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  // A plan that is still running needs no recharge: only the promise for the old months moves.
  const later = form.result === "later" || form.result === "next_month"; const gives = later && ["ending", "expired", "inactive"].includes(row.state);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Call ${row.name}`} description={`Plan ends ${formatDate(row.plan_end)} · ${inr(row.amount)}${row.unpaid > 0 ? ` · ${inr(row.unpaid)} unpaid before` : ""}`} submitLabel="Save" size="md" disabled={!form.result} onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = await api.post(`/admin/recharge-due/${row.id}/call`, form, { idempotencyKey }); onSaved(); return r; }}>
      <p className="flex flex-wrap gap-2">{[row.phone, row.phone2].filter(Boolean).map((p) => <a key={p} href={`tel:${p}`} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-4 font-semibold tabular-nums text-primary"><PhoneCall className="h-4 w-4" /> {p}</a>)}</p>
      <div role="radiogroup" aria-label="What the customer said" className="grid gap-2 sm:grid-cols-2">
        {RESULTS.map(({ value, label, hint, icon: Icon }) => (
          <button key={value} type="button" role="radio" aria-checked={form.result === value} onClick={() => set({ result: value })} className={cn("flex min-h-14 cursor-pointer items-center gap-3 rounded-lg border-2 px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", form.result === value ? "border-primary bg-primary/5" : "border-input hover:border-primary/50")}>
            <Icon className="h-5 w-5 shrink-0 text-primary" /><span><span className="block text-sm font-medium">{label}</span><span className="block text-xs text-muted-foreground">{hint}</span></span></button>))}
      </div>
      {form.result === "send" && <><Field label="Staff" error={errors.staff} hint="Can be chosen later on the ticket"><StaffPair value={form.staff} onChange={(staff) => set({ staff })} /></Field><Field label="Date" error={errors.due_on}><DateInput value={form.due_on} onChange={(due_on) => set({ due_on })} presets={["today", "tomorrow"]} /></Field></>}
      {form.result === "later" && <Field label="Pays on" required error={errors.pay_on}><DateInput value={form.pay_on} onChange={(pay_on) => set({ pay_on })} min={todayIso()} presets={["tomorrow", "+7"]} /></Field>}
      {gives && <Field label="In the provider's portal" required hint={form.recharged ? `The new month is given now, unpaid: ${inr(row.amount)}` : "A Recharge ticket is made. The month is given when it is marked as done."}><SegmentedControl ariaLabel="In the provider's portal" value={form.recharged ? "yes" : "no"} onChange={(v) => set({ recharged: v === "yes" })} options={[{ value: "yes", label: "Recharged now" }, { value: "no", label: "Still to recharge" }]} /></Field>}
      {form.result && form.result !== "online" && <Field label={form.result === "next_month" ? "Reason" : "Note"} required={form.result === "next_month"} error={errors.reason}><Input value={form.reason} onChange={(e) => set({ reason: e.target.value })} /></Field>}
    </FormDialog>
  );
}

/** A month that is paid already is in the portal now. The end date can be another one there. */
export function RechargedDialog({ connectionId, name, month, onClose, onSaved }: { connectionId: number; name: string; month: Pick<PaidMonth, "id" | "period_start" | "period_end">; onClose: () => void; onSaved: () => void }) {
  const [end, setEnd] = useState(month.period_end); const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Recharged in the portal" description={`${name}. Paid already, from ${formatDate(month.period_start)}.`} submitLabel="Mark as recharged" size="sm" onFieldErrors={setErrors} successMessage="Marked as recharged"
      onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = await api.post(`/admin/recharge-due/${connectionId}/recharged`, { recharge_id: month.id, period_end: end }, { idempotencyKey }); onSaved(); return r; }}>
      <Field label="New end date in the portal" required error={errors.period_end} hint="Change it only if the portal shows another day"><DateInput value={end} onChange={setEnd} min={month.period_start} /></Field>
    </FormDialog>
  );
}
