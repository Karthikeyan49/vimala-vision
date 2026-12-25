import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Globe, IndianRupee, PhoneCall, PhoneOff, Send, CalendarPlus } from "lucide-react";
import { Screen, TabbedList } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { RecordPicker, StaffPair } from "@/components/erp/Pickers";
import { DateInput } from "@/components/forms";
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

type Result = "online" | "send" | "next_month" | "not_reachable";
export interface DueRow { id: number; customer_id: number; name: string; phone: string; phone2: string; service: string; user_ref: string | null; plan_name: string; amount: number; plan_end: string; state: ConnectionState; hub_name: string | null; has_location: boolean; unpaid_months: number; unpaid: number; call: { result: Result; reason: string; by: string; at: string; ticket_id: number | null } | null }
const RESULTS: { value: Result; label: string; hint: string; icon: typeof Globe }[] = [
  { value: "online", label: "Will pay online", hint: "Checked with the next upload", icon: Globe }, { value: "send", label: "Send someone", hint: "Makes a collection ticket", icon: Send },
  { value: "next_month", label: "Will pay next month", hint: "The month is given now and stays unpaid", icon: CalendarPlus }, { value: "not_reachable", label: "Not reachable", hint: "Call again later", icon: PhoneOff },
];
const said = (r: Result) => RESULTS.find((x) => x.value === r)?.label ?? r;
const fetchDue = listFetcher<DueRow, { counts: Record<string, number> }>("/admin/recharge-due");
const ends = (d: string) => { const n = daysBetween(todayIso(), d) ?? 0; return n === 0 ? "Today" : n === 1 ? "Tomorrow" : n === -1 ? "Yesterday" : n > 0 ? `In ${n} days` : `${-n} days ago`; };

/** The call list of the morning, and everybody who is due or expired. */
export default function Due() {
  const { canEdit } = useAuth();
  const navigate = useNavigate();
  const list = useServerList(fetchDue, { defaultSort: "plan_end", filterKeys: ["tab", "hub_id", "call"], tabKeys: ["tab"], defaultFilters: { tab: "calls" } });
  const [call, setCall] = useState<DueRow | null>(null);
  const c = list.summary?.counts; const n = (k: string) => c?.[k] ?? 0;
  const edit = canEdit("recharge_due"); const collect = canEdit("collections");
  return (
    <Screen code="RC-01" title="Due and expired" description="Call list: plans that end today or tomorrow, and those that ended yesterday. BSNL customers pay online themselves and are not here."
      subtitle={c ? (n("to_call") ? `${n("to_call")} still to call today` : "Everybody on the call list is called") : undefined}
      actions={<ListExport list={list} spec={{ key: "due", title: "Due and expired", columns: [["name", "Customer", (r) => r.name], ["phone", "Mobile", (r) => r.phone], ["service", "Service", (r) => r.service], ["ref", "User ID", (r) => r.user_ref], ["area", "Area", (r) => r.hub_name], ["end", "Plan ends", (r) => formatDate(r.plan_end)], ["amount", "Amount", (r) => r.amount], ["unpaid", "Unpaid before", (r) => r.unpaid], ["call", "Call", (r) => (r.call ? said(r.call.result) : "")], ["reason", "Reason", (r) => r.call?.reason]] }} />}>
      <TabbedList>
        <ListTabs ariaLabel="Due and expired" value={list.filters.tab} onValueChange={(v) => list.setFilter("tab", v)} tabs={[{ value: "calls", label: "Call list", count: n("calls") }, { value: "today", label: "Ends today", count: n("today") }, { value: "tomorrow", label: "Ends tomorrow", count: n("tomorrow") }, { value: "yesterday", label: "Ended yesterday", count: n("yesterday") }, { value: "expired", label: "Expired", count: n("expired") }, { value: "unpaid", label: "Unpaid months", count: n("unpaid") }]} />
        <ListShell list={list} searchPlaceholder="Name, mobile or user ID…" itemLabel="customers" empty="Nobody here" rowLabel={(r) => r.name} rowHref={(r) => `/customers/${r.customer_id}`}
          mainFilter={<RecordPicker kind="area" aria-label="Area" value={list.filters.hub_id} clearLabel="All areas" onChange={(o) => list.setFilter("hub_id", o?.value ?? "")} />}
          moreFilters={<Field label="Call"><NativeSelect value={list.filters.call} placeholder="All" onChange={(v) => list.setFilter("call", v)} options={[{ value: "none", label: "Not called yet" }, ...RESULTS.map((r) => ({ value: r.value, label: r.label }))]} /></Field>}
          rowActions={edit || collect ? (r) => <>{edit && <DropdownMenuItem onSelect={() => setCall(r)}><PhoneCall className="h-4 w-4" /> Write down the call</DropdownMenuItem>}{collect && <DropdownMenuItem onSelect={() => navigate(`/collections/new?connection=${r.id}`)}><IndianRupee className="h-4 w-4" /> Collect payment</DropdownMenuItem>}</> : undefined}
          columns={[
            { key: "name", label: "Customer", sortKey: "name", render: (r) => <><span className="font-medium text-foreground">{r.name}</span><small className="block text-xs text-muted-foreground">{r.service} {r.user_ref}</small></> },
            { key: "phone", label: "Mobile", render: (r) => <a href={`tel:${r.phone}`} onClick={(e) => e.stopPropagation()} className="whitespace-nowrap font-medium text-primary hover:underline">{r.phone}</a> }, { key: "area", label: "Area", sortKey: "area", minor: true, render: (r) => r.hub_name ?? "—" },
            { key: "end", label: "Plan ends", sortKey: "plan_end", render: (r) => <span className="whitespace-nowrap">{formatDate(r.plan_end)}<small className={cn("block text-xs", (daysBetween(todayIso(), r.plan_end) ?? 0) < 0 ? "text-destructive" : "text-muted-foreground")}>{ends(r.plan_end)}</small></span> },
            { key: "amount", label: "Amount", sortKey: "amount", align: "right", render: (r) => <>{inr(r.amount)}{r.unpaid > 0 && <small className="block text-xs text-warning">{r.unpaid_months} unpaid, {inr(r.unpaid)}</small>}</> },
            { key: "call", label: "Call", render: (r) => (r.call ? <><StatusBadge value={r.call.result === "not_reachable" ? "pending" : r.call.result === "next_month" ? "part" : "assigned"} label={said(r.call.result)} /><small className="mt-0.5 block text-xs text-muted-foreground">{[r.call.reason, formatWhen(r.call.at)].filter(Boolean).join(" · ")}</small>{r.call.ticket_id && <Link onClick={(e) => e.stopPropagation()} className="text-xs text-primary hover:underline" to={`/tickets/${r.call.ticket_id}`}>Open ticket</Link>}</>
              : edit ? <Button size="sm" variant="outline" onClick={(e) => { e.stopPropagation(); setCall(r); }}><PhoneCall className="h-3.5 w-3.5" /> Call</Button> : <span className="text-muted-foreground">Not called</span>) },
          ]} />
      </TabbedList>
      {call && <CallDialog row={call} onClose={() => setCall(null)} onSaved={() => list.reload()} />}
    </Screen>
  );
}

/** What the customer said. */
export function CallDialog({ row, onClose, onSaved }: { row: Pick<DueRow, "id" | "name" | "phone" | "phone2" | "plan_end" | "amount" | "unpaid">; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ result: "" as Result | "", reason: "", staff: [] as number[], due_on: todayIso() });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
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
      {form.result && form.result !== "online" && <Field label={form.result === "next_month" ? "Reason" : "Note"} required={form.result === "next_month"} error={errors.reason}><Input value={form.reason} onChange={(e) => set({ reason: e.target.value })} /></Field>}
    </FormDialog>
  );
}
