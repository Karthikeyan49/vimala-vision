import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeftRight, CalendarDays, CheckCircle2, IndianRupee, MapPin, Package, Pencil, Phone, Plus, Router, Ticket, Unplug, UserRound } from "lucide-react";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { RecordRoute } from "@/components/erp/recordSurface";
import { FormDialog } from "@/components/erp/FormDialog";
import { Field } from "@/components/list/Field";
import { DateInput, mapsLink } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useRecord } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { confirmAction } from "@/lib/confirm";
import { addDaysIso, daysBetween, formatDate, formatDateTime, inr, todayIso } from "@/lib/format";
import { laterText } from "@/lib/money";
import { userRefLabel } from "@/lib/service";
import { statusLabel } from "@/lib/status";
import { RechargedDialog } from "@/pages/recharge/Due";
import type { Connection, CustomerCard, Recharge } from "@/types/vv";
import { ConnectionDialog } from "./ConnectionDialog";

const endsText = (k: Connection) => {
  const n = k.plan_end ? daysBetween(todayIso(), k.plan_end) ?? 0 : null;
  return n === null ? "No date saved" : n === 0 ? "Ends today" : n > 0 ? `In ${n} day${n === 1 ? "" : "s"}` : `${-n} day${n === -1 ? "" : "s"} ago`;
};

/** The history card: everything about one customer in one place. */
export default function CustomerDetail() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { canEdit, modules } = useAuth();
  const { data: c, loading, error, setData, reload } = useRecord<CustomerCard>("/admin/customers", id);
  const [done, setDone] = useState<Recharge | null>(null);
  const [dialog, setDialog] = useState<{ kind: "connection"; k?: Connection } | { kind: "leave"; k: Connection } | null>(null);
  const edit = canEdit("customers");
  /** Paid, and somebody still has to recharge it in the portal. The first such month of a connection can be marked. */
  const waits = (r: Recharge) => !!r.portal_due && !r.portal_done_at;
  const firstWaiting = (r: Recharge) => waits(r) && !c?.recharges.some((x) => x.connection_id === r.connection_id && waits(x) && x.period_start < r.period_start);
  const has = (m: string) => !modules || modules.includes(m);

  // "Add connection" from the list lands here with the popup open.
  useEffect(() => { if (params.get("add") === "1" && c) { setDialog({ kind: "connection" }); setParams({}, { replace: true }); } }, [params, c, setParams]);

  // The four cards speak about the connection that needs attention first.
  const main = c && ([...c.connections].sort((a, b) => ["expired", "ending", "inactive", "active"].indexOf(a.state) - ["expired", "ending", "inactive", "active"].indexOf(b.state)).find((k) => k.status === "active") ?? c.connections[0]);
  const reconnect = async (k: Connection) => {
    if (!(await confirmAction({ title: k.status === "disconnected" ? "Connect again?" : "Cancel the disconnection?", body: `${k.service} ${k.user_ref ?? ""} becomes active.`, confirmLabel: "Yes, make it active" }))) return;
    setData((await api.post<CustomerCard>(`/admin/connections/${k.id}/reconnect`)).data);
  };

  return (
    <RecordRoute backTo="/customers" backLabel="Customers">
      <RecordDrawer open onOpenChange={() => undefined} loading={loading && !c} error={error} icon={UserRound}
        title={c?.name ?? "Customer"} eyebrow={c?.customer_code} badge={main && <StatusBadge value={main.state} />}
        subtitle={c && c.connections.map((k) => `${k.service} ${k.user_ref ?? ""}`).join(" · ")}
        facts={c && main ? [
          { icon: Phone, label: c.phone2 ? `Mobile · ${c.phone2}` : "Mobile", value: c.phone, href: `tel:${c.phone}` },
          { icon: MapPin, label: "Area", value: main.hub_name },
          { icon: Router, label: "ONT", value: [main.make, main.mac].filter(Boolean).join(" ") || null },
          { icon: CalendarDays, label: "Customer since", value: main.connected_on ? formatDate(main.connected_on) : null },
        ] : undefined}
        actions={c && <>
          {edit && <Button variant="outline" onClick={() => setDialog({ kind: "connection" })}><Plus className="h-4 w-4" /> Add connection</Button>}
          {edit && <Button variant="outline" onClick={() => navigate(`/customers/${id}/edit`)}><Pencil className="h-4 w-4" /> Edit</Button>}
          {canEdit("collections") && main && main.service !== "BSNL" && main.status !== "pending" && <Button variant="outline" onClick={() => navigate(`/collections/new?connection=${main.id}`)}><IndianRupee className="h-4 w-4" /> Collect payment</Button>}
          {canEdit("tickets") && main && <Button onClick={() => navigate(`/tickets/new?connection=${main.id}`)}><Ticket className="h-4 w-4" /> New ticket</Button>}
        </>}
        figures={c && main ? [
          { label: "Plan ends", value: main.plan_end ? formatDate(main.plan_end) : "Not saved", sub: main.plan_end ? endsText(main) : main.plan_name || "No plan", tone: ["expired", "inactive"].includes(main.state) ? "warn" : "default", icon: CalendarDays },
          { label: "Amount due", value: inr(c.amount_due), sub: c.months_due ? `${c.months_due} unpaid recharge${c.months_due === 1 ? "" : "s"}` : "Nothing unpaid", tone: c.amount_due > 0 ? "warn" : "default", icon: IndianRupee },
          { label: "Free replacements", value: c.free_replacements, sub: c.free_replacements ? "Given free so far" : "None given", icon: Package },
          { label: "Open tickets", value: c.open_tickets, sub: `${c.tickets.length}${c.tickets.length === 30 ? "+" : ""} in all`, icon: Ticket },
        ] : undefined}>
        {c && <>
          {c.connections.map((k) => (
            <DrawerSection key={k.id} title={`${k.service} connection`} icon={Router} aside={false}
              action={<><StatusBadge value={k.state} />{edit && <Button size="sm" variant="outline" onClick={() => setDialog({ kind: "connection", k })}>Edit</Button>}
                {edit && (k.status === "disconnected" || k.disconnect_on
                  ? <Button size="sm" variant="outline" onClick={() => void reconnect(k)}>{k.status === "disconnected" ? "Connect again" : "Not leaving"}</Button>
                  : k.status === "active" && <>{canEdit("shifting") && <Button size="sm" variant="outline" asChild><Link to={`/shifting/new?connection=${k.id}`}><ArrowLeftRight className="h-3.5 w-3.5" /> Shift</Link></Button>}<Button size="sm" variant="outline" onClick={() => setDialog({ kind: "leave", k })}><Unplug className="h-3.5 w-3.5" /> Disconnect</Button></>)}</>}>
              {k.status === "active" && c.recharges.filter((r) => r.connection_id === k.id && firstWaiting(r)).map((r) => <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/25 bg-primary/5 px-3 py-2 text-sm"><span>{r.portal_due! <= todayIso() ? "Recharge today: already paid" : `Paid already. Recharge in the portal on ${formatDate(r.portal_due)}`}, for {formatDate(r.period_start)} to {formatDate(r.period_end)}.</span>{canEdit("recharge_due") && <Button size="sm" variant="outline" onClick={() => setDone(r)}><CheckCircle2 className="h-3.5 w-3.5" /> Mark as recharged</Button>}</div>)}
              {k.disconnect_on && k.status === "active" && <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm">Leaving on {formatDate(k.disconnect_on)}. Collect our items before that.</p>}
              <Facts cols={3} items={[
                [userRefLabel(k.service), k.user_ref], ["Plan", k.plan_name], ["Amount", k.amount ? `${inr(k.amount)}${k.months > 1 ? ` for ${k.months} months` : ""}` : null],
                ["Plan ends", k.plan_end ? `${formatDate(k.plan_end)} · ${endsText(k)}` : null], ["Installation address", k.address], ["Area", k.hub_name],
                ["Map location", k.latitude !== null ? <a className="text-primary hover:underline" href={mapsLink(k)} target="_blank" rel="noreferrer">Open map</a> : "Not saved yet"],
                ["Make", k.make], ["MAC", k.mac], ["EPON or GPON", k.technology], ["Power level", k.power_level], ["Connected on", formatDate(k.connected_on)], ["Disconnected on", k.disconnected_on ? formatDate(k.disconnected_on) : null],
              ]} />
            </DrawerSection>
          ))}
          <DrawerSection title="Recharges" icon={IndianRupee} aside={false}>
            <MiniTable rows={c.recharges} empty="No recharges yet" columns={[
              { label: "Period", render: (r) => `${formatDate(r.period_start)} to ${formatDate(r.period_end)}` },
              { label: "Plan", render: (r) => <>{r.plan_name || "—"}<small className="block text-xs text-muted-foreground">{r.service}</small></> },
              { label: "Paid on", render: (r) => r.paid_on ? <>{formatDate(r.paid_on)}<small className="block text-xs text-muted-foreground">{r.paid_via === "online" ? "Online, to the provider" : "To us"}{waits(r) ? `, recharge on ${formatDate(r.portal_due)}` : ""}</small></> : r.carried ? <>Pay later<small className="block text-xs text-muted-foreground">{laterText(r)}</small></> : "—" },
              { label: "Amount", align: "right", render: (r) => inr(r.amount) },
              { label: "Status", render: (r) => (r.carried && r.status === "unpaid" ? <StatusBadge value="later" className={r.pay_on && r.pay_on <= todayIso() ? "border-red-200 bg-red-50 text-red-600" : undefined} /> : <StatusBadge value={r.status} />) },
            ]} />
          </DrawerSection>
          <DrawerSection title="Tickets" icon={Ticket} aside={false}>
            <MiniTable rows={c.tickets} empty="No tickets yet" onRowClick={has("tickets") ? (t) => navigate(`/tickets/${t.id}`) : undefined} columns={[
              { label: "Ticket", render: (t) => <>{t.ticket_number}<small className="block text-xs text-muted-foreground">{formatDate(t.created_at)}</small></> },
              { label: "Work", render: (t) => <>{t.title}<small className="block text-xs text-muted-foreground">{statusLabel(t.kind)}</small></> },
              { label: "Staff", render: (t) => t.staff ?? "—" }, { label: "Power", render: (t) => t.power_reading || "—" },
              { label: "Status", render: (t) => <StatusBadge value={t.temp_fix && t.status === "accepted" ? "temporary" : t.status} /> },
            ]} />
          </DrawerSection>
          <DrawerSection title="Items given and returned" icon={Package} aside={false}>
            <MiniTable rows={c.items} empty="No items recorded yet" columns={[
              { label: "Date", render: (i) => formatDate(i.on_date) },
              { label: "Item", render: (i) => <>{i.item_name}<small className="block text-xs text-muted-foreground">{[i.make, i.mac].filter(Boolean).join(" ")}</small></> },
              { label: "Quantity", align: "right", render: (i) => `${i.qty} ${i.uom}` },
              { label: "Reason", render: (i) => <>{statusLabel(i.reason)}{i.direction === "given" && <small className="block text-xs text-muted-foreground">{i.is_free ? "Free" : inr(i.amount)}</small>}</> },
              { label: "", render: (i) => <StatusBadge value={i.direction} /> },
            ]} />
          </DrawerSection>
          <Facts title="Details" cols={2} items={[
            ["Permanent address", c.permanent_address], ["Second mobile", c.phone2], ["Email", c.email], ["GSTIN", c.gstin], ["Locality", c.locality], ["Added on", formatDate(c.created_at)],
          ]} />
          {c.notes && <DrawerSection title="Notes"><p className="whitespace-pre-wrap text-sm">{c.notes}</p></DrawerSection>}
          <DrawerSection title="History">
            {c.history.length ? <ol className="space-y-3 text-sm">{c.history.map((h) => <li key={h.id}><p>{h.note}</p><p className="text-xs text-muted-foreground">{formatDateTime(h.created_at)}{h.done_by && ` · ${h.done_by}`}</p></li>)}</ol> : <p className="text-sm text-muted-foreground">Nothing yet</p>}
          </DrawerSection>
        </>}
      </RecordDrawer>
      {dialog?.kind === "connection" && <ConnectionDialog customerId={id} connection={dialog.k} onClose={() => setDialog(null)} onSaved={setData} />}
      {done && <RechargedDialog connectionId={done.connection_id} name={`${c?.name}, ${done.service} ${done.user_ref ?? ""}`} month={done} onClose={() => setDone(null)} onSaved={() => void reload()} />}
      {dialog?.kind === "leave" && <LeaveDialog k={dialog.k} onClose={() => setDialog(null)} onSaved={setData} />}
    </RecordRoute>
  );
}

function LeaveDialog({ k, onClose, onSaved }: { k: Connection; onClose: () => void; onSaved: (c: CustomerCard) => void }) {
  const [form, setForm] = useState({ disconnect_on: addDaysIso(todayIso(), 3) ?? "", reason: "" });
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Disconnect ${k.service} ${k.user_ref ?? ""}`} size="sm" submitLabel="Save" description="With today's date it is disconnected now. With a later date it shows on the dashboard 3 days before, so our items are collected in time."
      onSubmit={async ({ idempotencyKey, confirmed }) => { const r = await api.post<CustomerCard>(`/admin/connections/${k.id}/disconnect`, { ...form, confirm: confirmed }, { idempotencyKey }); onSaved(r.data); return r; }}>
      <Field label="Disconnect on" required><DateInput value={form.disconnect_on} onChange={(disconnect_on) => setForm({ ...form, disconnect_on })} presets={["today", "tomorrow", "+7"]} /></Field>
      <Field label="Reason" required><Textarea rows={2} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
    </FormDialog>
  );
}
