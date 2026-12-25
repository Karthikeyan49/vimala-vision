import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Screen, TabbedList } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { RecordPicker, StaffPair } from "@/components/erp/Pickers";
import { DateInput } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { ListTabs } from "@/components/list/ListTabs";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { formatDate } from "@/lib/format";
import type { ConnectionState, TicketRow } from "@/types/vv";

interface Decide { id: number; customer_id: number; service: string; user_ref: string | null; plan_end: string | null; make: string; mac: string; disconnect_on: string | null; status: string; name: string; phone: string; hub_name: string | null; state: ConnectionState }
type Work = TicketRow & { items: number; collected: number; waiting: number };
type Counts = { counts: Record<string, number> };
const fetchRows = listFetcher<Decide | Work, Counts>("/admin/recovery");
const reasonOf = (d: Decide) => (d.disconnect_on && d.status === "active" ? `Leaves on ${formatDate(d.disconnect_on)}` : d.status === "disconnected" ? "Disconnected, our items are still there" : `Plan ended ${formatDate(d.plan_end)}`);

/** Whose items should come back, who collects them, and what the store waits for. */
export default function Recovery() {
  const { canEdit } = useAuth(); const edit = canEdit("recovery"); const navigate = useNavigate();
  const list = useServerList(fetchRows, { defaultSort: "", filterKeys: ["tab", "hub_id"], tabKeys: ["tab"], defaultFilters: { tab: "decide" } });
  const tab = list.filters.tab; const decide = tab === "decide"; const n = (k: string) => list.summary?.counts[k] ?? 0;
  const [picked, setPicked] = useState<Decide[]>([]); const [raise, setRaise] = useState<Decide[] | null>(null);
  const toggle = (d: Decide) => setPicked((p) => (p.some((x) => x.id === d.id) ? p.filter((x) => x.id !== d.id) : [...p, d]));
  return (
    <Screen code="TK-03" title="Recovery" description="Customers with no recharge for 3 months, and those who are leaving: decide, collect our items, and give them to the store."
      actions={<>{edit && decide && <Button disabled={!picked.length} title={picked.length ? undefined : "Tick customers first"} onClick={() => setRaise(picked)}>Collect from {picked.length || "ticked"} customer{picked.length === 1 ? "" : "s"}</Button>}
        <ListExport list={list} spec={{ key: "recovery", title: "Recovery", columns: decide ? [["name", "Customer", (r) => (r as Decide).name], ["phone", "Mobile", (r) => (r as Decide).phone], ["service", "Service", (r) => r.service], ["ref", "User ID", (r) => r.user_ref], ["area", "Area", (r) => r.hub_name], ["why", "Why", (r) => reasonOf(r as Decide)], ["mac", "MAC", (r) => r.mac]] : [["no", "Ticket", (r) => (r as Work).ticket_number], ["name", "Customer", (r) => (r as Work).customer_name], ["area", "Area", (r) => r.hub_name], ["staff", "Staff", (r) => (r as Work).staff?.map((s) => s.name).join(" and ")]] }} /></>}>
      <TabbedList>
        <ListTabs ariaLabel="Recovery" value={tab} onValueChange={(v) => { setPicked([]); list.setFilter("tab", v); }} tabs={[{ value: "decide", label: "To decide", count: n("decide") }, { value: "open", label: "Being collected", count: n("open") }, { value: "store", label: "Waiting for the store", count: n("store") }, { value: "done", label: "Finished", count: n("done") }]} />
        <ListShell list={list} searchPlaceholder="Name, mobile, user ID or MAC…" itemLabel={decide ? "customers" : "tickets"} empty={decide ? "Nobody to decide on" : "Nothing here"} rowLabel={(r) => (decide ? (r as Decide).name : (r as Work).ticket_number) ?? ""} rowHref={(r) => (decide ? `/customers/${(r as Decide).customer_id}` : `/tickets/${r.id}`)}
          mainFilter={<RecordPicker kind="area" aria-label="Area" value={list.filters.hub_id} clearLabel="All areas" onChange={(o) => list.setFilter("hub_id", o?.value ?? "")} />}
          columns={decide ? [
            { key: "name", label: "Customer", sortKey: "name", render: (x) => { const r = x as Decide; return <span className="flex items-start gap-3">{edit && <span onClick={(e) => e.stopPropagation()}><Checkbox className="mt-0.5" aria-label={`Choose ${r.name}`} checked={picked.some((p) => p.id === r.id)} onCheckedChange={() => toggle(r)} /></span>}<span><span className="font-medium text-foreground">{r.name}</span><small className="block text-xs text-muted-foreground">{r.service} {r.user_ref}</small></span></span>; } },
            { key: "phone", label: "Mobile", render: (r) => (r as Decide).phone }, { key: "area", label: "Area", sortKey: "area", render: (r) => r.hub_name ?? "—" }, { key: "why", label: "Why", sortKey: "plan_end", render: (r) => reasonOf(r as Decide) }, { key: "ont", label: "ONT", minor: true, render: (r) => [r.make, r.mac].filter(Boolean).join(" ") || "—" }, { key: "state", label: "Status", render: (r) => <StatusBadge value={(r as Decide).state} /> },
            ...(edit ? [{ key: "do", label: "Next step", render: (r: Decide | Work) => <Button size="sm" variant="outline" onClick={(e) => { e.stopPropagation(); setRaise([r as Decide]); }}>Collect items</Button> }] : []),
          ] : [
            { key: "no", label: "Ticket", sortKey: "number", render: (r) => <span className="whitespace-nowrap"><span className="font-medium text-foreground">{(r as Work).ticket_number}</span><small className="block text-xs text-muted-foreground">{formatDate((r as Work).created_at)}</small></span> }, { key: "name", label: "Customer", sortKey: "name", render: (r) => <>{(r as Work).customer_name}<small className="block text-xs text-muted-foreground">{r.service} {r.user_ref}</small></> },
            { key: "area", label: "Area", sortKey: "area", minor: true, render: (r) => r.hub_name ?? "—" }, { key: "staff", label: "Staff", render: (r) => (r as Work).staff?.map((s) => s.name).join(" and ") || <span className="text-warning">Nobody yet</span> }, { key: "items", label: "Items", render: (r) => { const w = r as Work; return tab === "open" ? `${w.items} to collect` : <>{w.collected} of {w.items} collected{w.waiting > 0 && <small className="block text-xs text-warning">{w.waiting} not received yet</small>}</>; } }, { key: "status", label: "Status", render: (r) => <StatusBadge value={r.status} label={r.status === "fixed" ? "Collected" : undefined} /> },
          ]} />
      </TabbedList>
      {raise && <RaiseDialog rows={raise} onClose={() => setRaise(null)} onSaved={() => { setPicked([]); if (raise.length === 1) navigate("/recovery?tab=open"); list.reload(); }} />}
    </Screen>
  );
}

function RaiseDialog({ rows, onClose, onSaved }: { rows: Decide[]; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ staff: [] as number[], due_on: "", note: "" }); const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={rows.length === 1 ? `Collect items from ${rows[0].name}` : `Collect items from ${rows.length} customers`} submitLabel="Save ticket" size="md" onFieldErrors={setErrors} description="A recovery ticket lists the ONT, splitter, patch cord, closure and cable. Staff tick each one."
      onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = await api.post("/admin/recovery", { ...form, connection_ids: rows.map((x) => x.id) }, { idempotencyKey }); onSaved(); return r; }}>
      <Field label="Staff" error={errors.staff} hint="Can be chosen later"><StaffPair value={form.staff} onChange={(staff) => setForm({ ...form, staff })} /></Field>
      <Field label="Date" error={errors.due_on}><DateInput value={form.due_on} onChange={(due_on) => setForm({ ...form, due_on })} presets={["today", "tomorrow"]} /></Field>
      <Field label="Note"><Input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
    </FormDialog>
  );
}
