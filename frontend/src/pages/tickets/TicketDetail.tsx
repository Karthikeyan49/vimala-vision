import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { CalendarClock, Clock, IndianRupee, MapPin, Package, Pencil, Phone, Radio, RotateCcw, Router, Ticket, UsersRound } from "lucide-react";
import { toast } from "sonner";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { RecordRoute } from "@/components/erp/recordSurface";
import { FormDialog } from "@/components/erp/FormDialog";
import { blankItem, HeldLines, ItemLines, itemsBody, usedBody, usedOnt, type Held, type ItemLine, type Used } from "@/components/erp/ItemLines";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { Pipeline, type Step } from "@/components/erp/Pipeline";
import { PhotoInput, PhotoTile } from "@/components/erp/PhotoTile";
import { StaffPair } from "@/components/erp/Pickers";
import { DateInput, mapsLink, SegmentedControl } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { askReason, confirmAction } from "@/lib/confirm";
import { compressImage } from "@/lib/image";
import { addDaysIso, daysBetween, formatDate, formatDateTime, formatQty, inr, todayIso } from "@/lib/format";
import { laterText } from "@/lib/money";
import { userRefLabel } from "@/lib/service";
import { statusLabel } from "@/lib/status";
import type { TicketDetail as T } from "@/types/vv";
import { TicketStatus, waitText } from "./ticketParts";

const PHOTO = { issue: "Issue", power: "Power level", other: "Other" } as const;

function steps(t: T): Step[] {
  if (t.kind === "recharge") return [{ key: "new", title: "Asked for", detail: formatDateTime(t.created_at), state: "done" }, { key: "closed", title: "Recharged", detail: t.closed_at ? formatDateTime(t.closed_at) : undefined, state: t.status === "closed" ? "done" : t.status === "cancelled" ? "stopped" : "current" }];
  const words = t.kind === "recovery" ? ["Requested", "Assigned", "Collected", "Store received"] : t.kind === "collection" ? ["New", "Assigned", "Accepted", "Collected"] : ["New", "Assigned", "Accepted", t.kind === "office" ? "Done" : "Fixed", "Closed"];
  const order = t.kind === "recovery" ? ["new", "assigned", "fixed", "closed"] : t.kind === "collection" ? ["new", "assigned", "accepted", "closed"] : ["new", "assigned", "accepted", "fixed", "closed"];
  const when: Record<string, string | null> = { new: t.created_at, assigned: t.assigned_at, accepted: t.accepted_at, fixed: t.fixed_at, closed: t.closed_at ?? (t.kind === "collection" ? t.fixed_at : null) };
  const status = t.kind === "recovery" && t.status === "accepted" ? "assigned" : t.kind === "collection" && t.status === "fixed" ? "closed" : t.status;
  const at = order.indexOf(status);
  return order.map((k, i) => ({
    key: k, title: words[i], detail: when[k] ? formatDateTime(when[k]) : undefined,
    state: t.status === "cancelled" ? (i === 0 ? "done" : "stopped") : i <= at ? "done" : i === at + 1 ? "current" : "todo",
  }));
}

const staffCard = (t: T) => ({ label: "Staff", value: t.staff.length ? t.staff.map((s) => s.name).join(", ") : "Nobody yet", sub: t.staff.map((s) => s.phone).filter(Boolean).join(" · ") || "Not given to anyone", icon: UsersRound, tone: t.staff.length ? "default" : "warn" } as const);

export default function TicketDetailPage() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const { canEdit } = useAuth();
  const { data: t, loading, error, setData } = useRecord<T>("/admin/tickets", id);
  const [dialog, setDialog] = useState<"assign" | "finish" | "note" | "items" | "recover" | "recharge" | null>(null);
  const [busy, setBusy] = useState(false);
  const edit = canEdit("tickets");
  const open = !!t && ["new", "assigned", "accepted"].includes(t.status);

  const act = async (path: string, body: unknown = {}) => {
    setBusy(true);
    try { const r = await api.post<T>(`/admin/tickets/${id}/${path}`, body); setData(r.data); if (r.message) toast.success(r.message); } catch (e) { toast.error(errorMessage(e)); }
    setBusy(false);
  };
  const cancel = async () => { const reason = await askReason({ title: "Cancel this ticket?", submit: "Cancel ticket", destructive: true }); if (reason) void act("cancel", { reason }); };
  const reopen = async () => { const reason = await askReason({ title: "Open this ticket again?", submit: "Open again", body: "It goes back to the same people, marked urgent." }); if (reason) void act("reopen", { reason }); };

  const next = !t || !edit ? null
    : t.kind === "recharge" ? (open ? <NextStepBanner step={{ title: "Recharge it in the provider's portal, then mark it here", detail: "The new month is given then, and stays unpaid until the customer pays.", action: null }} action={canEdit("recharge_due") && <Button size="sm" onClick={() => setDialog("recharge")}>Recharged</Button>} /> : null)
    : t.status === "new" ? <NextStepBanner step={{ title: "Give it to someone", detail: "One or two people. They get it on their phone.", action: null }} action={<Button size="sm" disabled={busy} onClick={() => setDialog("assign")}>Give to staff</Button>} />
    : t.kind === "collection" && open ? <NextStepBanner step={{ title: `${t.staff.map((s) => s.name).join(" and ")} collects it`, detail: "Or save the payment here when the customer pays at the office.", action: null }} action={canEdit("collections") && <Button size="sm" variant="outline" onClick={() => navigate(`/collections/new?connection=${t.connection_id}&ticket=${id}`)}>Collect payment</Button>} />
    : t.kind === "recovery" && open ? <NextStepBanner step={{ title: "Collect the items", detail: "Staff tick every item on their phone, or it is written here.", action: null }} action={<Button size="sm" variant="outline" onClick={() => setDialog("recover")}>Tick the items</Button>} />
    : t.kind === "recovery" && t.status === "fixed" ? <NextStepBanner step={{ title: "Waiting for the store", detail: "The ticket closes when the store has received every item.", action: null }} />
    : t.status === "assigned" && t.kind !== "recovery" ? <NextStepBanner step={{ title: `Waiting for ${t.staff.map((s) => s.name).join(" and ")} to accept`, detail: "If they said yes on the phone, accept it here.", action: null }} action={<Button size="sm" variant="outline" disabled={busy} onClick={() => void act("accept")}>Accept for them</Button>} />
    : t.status === "accepted" && ["issue", "office"].includes(t.kind) ? <NextStepBanner step={t.temp_fix ? { title: `Finish properly on ${formatDate(t.temp_date)}`, detail: t.temp_reason, action: null } : { title: "Staff finish it on their phone", detail: t.kind === "issue" ? "Two photos are needed: the issue and the power level." : "Or mark it as done here.", action: null }} action={<Button size="sm" variant="outline" disabled={busy} onClick={() => setDialog("finish")}>Finish here</Button>} />
    : t.status === "fixed" && t.kind !== "recovery" ? <NextStepBanner step={{ title: "Ask the customer, then close", detail: "If it is not good, open it again.", action: null }} action={<><Button size="sm" disabled={busy} onClick={() => void act("close")}>Close ticket</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => void reopen()}><RotateCcw className="h-3.5 w-3.5" /> Not good, open again</Button></>} />
    : null;

  return (
    <RecordRoute backTo="/tickets" backLabel="All tickets">
      <RecordDrawer open onOpenChange={() => undefined} loading={loading && !t} error={error} icon={Ticket} title={t?.ticket_number ?? "Ticket"} eyebrow={t && `${statusLabel(t.kind)} · raised by ${t.raised_by}`} badge={t && <TicketStatus t={t} />}
        subtitle={t && t.title}
        facts={t && t.customer_id ? [
          { icon: UsersRound, label: t.customer_code ?? "Customer", value: t.customer_name, href: `/customers/${t.customer_id}` },
          { icon: Phone, label: t.customer_phone2 ? `Mobile · ${t.customer_phone2}` : "Mobile", value: t.customer_phone, href: `tel:${t.customer_phone}` },
          { icon: Router, label: userRefLabel(t.service), value: `${t.service} ${t.user_ref ?? ""}` },
          { icon: MapPin, label: t.latitude !== null ? "Open map" : "No map location", value: t.hub_name ?? t.address ?? "—", href: t.latitude !== null ? mapsLink(t) : undefined },
        ] : undefined}
        actions={t && edit && <>
          {open && <Button variant="outline" onClick={() => void cancel()}>Cancel ticket</Button>}
          {["fixed", "closed"].includes(t.status) && ["issue", "office"].includes(t.kind) && <Button variant="outline" onClick={() => void reopen()}>Open again</Button>}
          {open && t.kind === "issue" && t.staff.length > 0 && <Button variant="outline" onClick={() => setDialog("items")}><Package className="h-4 w-4" /> Ask for items</Button>}
          {open && <Button variant="outline" onClick={() => navigate(`/tickets/${id}/edit`)}><Pencil className="h-4 w-4" /> Edit</Button>}
          {open && t.kind !== "recharge" && <Button onClick={() => setDialog("assign")}><UsersRound className="h-4 w-4" /> {t.staff.length ? "Change staff" : "Give to staff"}</Button>}
        </>}
        figures={t ? (t.kind === "recovery" ? [
          { label: "Items to collect", value: t.recovery.length, sub: "On the list", icon: Package }, { label: "Collected", value: t.recovery.filter((i) => i.recovered).length, sub: `${t.recovery.filter((i) => i.return_status && i.return_status !== "pending").length} received by the store`, icon: Package },
          { label: "Days left", value: !t.due_on ? "No date" : !open ? "Done" : daysBetween(todayIso(), t.due_on) ?? "—", sub: t.due_on ? `For ${formatDate(t.due_on)}` : "Set a date with Edit", icon: Clock, tone: open && t.due_on && t.due_on < todayIso() ? "warn" : "default" }, staffCard(t),
        ] : t.recharge ? [
          { label: "Amount", value: inr(t.recharge.amount), sub: "Paid later", icon: IndianRupee }, { label: "Pays", value: t.recharge.pay_on ? formatDate(t.recharge.pay_on) : "With next month", sub: t.recharge.pay_on ? "Promised day" : "When the new month ends", icon: CalendarClock },
          { label: "Plan", value: t.recharge.plan_name || "—", sub: `${t.recharge.months} month${t.recharge.months === 1 ? "" : "s"}`, icon: Router }, { label: "Asked by", value: t.recharge.asked_by, sub: `Written down by ${t.raised_by}`, icon: UsersRound },
        ] : t.to_collect ? [
          { label: "To collect", value: inr(t.to_collect.due), sub: `${t.to_collect.months} month${t.to_collect.months === 1 ? "" : "s"}`, icon: IndianRupee }, staffCard(t),
          { label: "Waiting time", value: waitText(t.waiting_minutes), sub: "Since the call", icon: Clock }, { label: "Plan ends", value: t.plan_end ? formatDate(t.plan_end) : "—", sub: t.plan_name || "No plan name", icon: CalendarClock },
        ] : [
          { label: "Waiting time", value: waitText(t.waiting_minutes), sub: open ? "Since the call" : "From call to finish", icon: Clock, tone: open && t.waiting_minutes > 1440 ? "warn" : "default" },
          staffCard(t),
          { label: "Power level", value: t.power_reading || t.power_level || "—", sub: t.power_reading ? "Read on this job" : t.power_level ? "Last saved" : "Not read yet", icon: Radio },
          { label: "Materials used", value: t.materials.length, sub: t.temp_count ? `${t.temp_count} temporary fix${t.temp_count === 1 ? "" : "es"}` : "On this ticket", icon: Package },
        ]) : undefined}
        next={next}>
        {t && <>
          {t.status === "cancelled" && <p className="rounded-lg border bg-muted px-4 py-3 text-sm">Cancelled: {t.cancel_reason}</p>}
          <Pipeline title="Progress" label="Ticket progress" steps={steps(t)} />
          {t.kind === "recovery" && <DrawerSection title="Items to collect" aside={false}><MiniTable rows={t.recovery} empty="Nothing on the list" columns={[{ label: "Item", render: (i) => <>{i.label}{(i.make || i.mac) && <small className="block text-xs text-muted-foreground">{[i.make, i.mac].filter(Boolean).join(" ")}</small>}</> }, { label: "Result", render: (i) => (i.recovered === null ? <span className="text-muted-foreground">Not answered yet</span> : i.recovered ? <StatusBadge value="received" label="Recovered" /> : <StatusBadge value="inactive" label="Not recovered" />) }, { label: "Store", render: (i) => (i.recovered === false ? i.reason : i.return_status ? <StatusBadge value={i.return_status} label={i.return_status === "pending" ? "Not received yet" : undefined} /> : "—") }]} /></DrawerSection>}
          {t.to_collect && <DrawerSection title="To collect" icon={IndianRupee} aside={false}><MiniTable rows={t.to_collect.lines.map((l) => ({ id: l.recharge_id ?? 0, ...l }))} empty="Nothing is to be collected" footer={[{ label: "Total", value: inr(t.to_collect.due), strong: true }]} columns={[
            { label: "Period", render: (l) => <>{formatDate(l.period_start)} to {formatDate(l.period_end)}<small className="block text-xs text-muted-foreground">{l.service} {l.plan_name}</small></> },
            { label: "", render: (l) => (l.carried ? <><StatusBadge value="later" /><small className="mt-0.5 block text-xs text-muted-foreground">{laterText(l)}</small></> : l.recharge_id === null ? <StatusBadge value="new" label="New month" /> : <StatusBadge value="unpaid" />) },
            { label: "Amount", align: "right", render: (l) => inr(l.left) }]} /></DrawerSection>}
          {["issue", "office"].includes(t.kind) && (
            <DrawerSection title="Photos" aside={false} action={edit && open && <AddPhoto id={id} onSaved={setData} />}>
              {t.photos.length ? <div className="flex flex-wrap gap-4">{t.photos.map((p) => <PhotoTile key={p.id} path={`/admin/tickets/${id}/photos/${p.id}`} label={PHOTO[p.type]} removed={p.removed} note={`${formatDateTime(p.taken_at)}${p.by ? ` · ${p.by}` : ""}`} />)}</div>
                : <p className="text-sm text-muted-foreground">{t.kind === "issue" ? "No photos yet. The issue and the power level are both needed to finish." : "No photos"}</p>}
            </DrawerSection>
          )}
          {!["recharge", "collection"].includes(t.kind) && <DrawerSection title="Materials" icon={Package} aside={false}>
            <MiniTable rows={[...t.asked.map((a) => ({ id: `a${a.id}`, name: a.items ?? "", detail: a.indent_no, qty: 0, uom: "", status: "requested" })), ...t.items.filter((i) => i.direction === "returned" && t.kind !== "recovery").map((i) => ({ id: `i${i.id}`, name: i.item_name, detail: [i.make, i.mac].filter(Boolean).join(" "), qty: Number(i.qty), uom: i.uom, status: "taken" })), ...t.materials.map((m) => ({ id: `m${m.id}`, name: m.name, detail: [m.mac, m.by_name].filter(Boolean).join(" · "), qty: Number(m.qty), uom: m.uom, status: m.status }))]} empty="No materials on this ticket"
              columns={[{ label: "Item", render: (m) => <>{m.name}{m.detail && <small className="block text-xs text-muted-foreground">{m.detail}</small>}</> }, { label: "Quantity", align: "right", render: (m) => (m.qty ? `${formatQty(m.qty)} ${m.uom}` : "—") }, { label: "Status", render: (m) => <StatusBadge value={m.status} label={({ approved: "Used", pending: "Waiting for the store", requested: "Asked from the store", taken: "Taken back" } as Record<string, string>)[m.status]} /> }]} />
          </DrawerSection>}
          <Facts title="Details" cols={2} items={[
            ["Problem", t.problem], [t.kind === "recharge" ? "Recharge on" : "Date", t.due_on ? formatDate(t.due_on) : null], [t.kind === "issue" ? "What was wrong" : "Result", t.found], ["Power reading", t.power_reading], ["Installation address", t.address], ["Area", t.hub_name], ["Make", t.make], ["MAC", t.mac], ["Plan", t.plan_name], ["Plan ends", t.plan_end ? formatDate(t.plan_end) : null],
            ["Finished at", t.finish_lat !== null ? <a key="f" className="text-primary hover:underline" target="_blank" rel="noreferrer" href={mapsLink({ latitude: t.finish_lat, longitude: t.finish_lng })}>Open map</a> : null],
          ]} />
          {t.note && <DrawerSection title="Notes"><p className="whitespace-pre-wrap text-sm">{t.note}</p></DrawerSection>}
          <DrawerSection title="History" action={edit && <Button size="sm" variant="outline" onClick={() => setDialog("note")}>Add note</Button>}>
            <ol className="space-y-3 text-sm">{t.history.map((h) => <li key={h.id}><p className="whitespace-pre-wrap">{h.note}</p><p className="text-xs text-muted-foreground">{formatDateTime(h.created_at)}{h.done_by && ` · ${h.done_by}`}</p></li>)}</ol>
          </DrawerSection>
        </>}
      </RecordDrawer>
      {t && dialog === "assign" && <AssignDialog t={t} onClose={() => setDialog(null)} onSaved={setData} />}
      {t && dialog === "finish" && <FinishDialog t={t} onClose={() => setDialog(null)} onSaved={setData} />}
      {t && dialog === "items" && <AskItemsDialog id={id} onClose={() => setDialog(null)} onSaved={setData} />}
      {t && dialog === "recover" && <RecoverDialog t={t} onClose={() => setDialog(null)} onSaved={setData} />}
      {t && dialog === "recharge" && <RechargeDialog t={t} onClose={() => setDialog(null)} onSaved={setData} />}
      {t && dialog === "note" && <NoteDialog id={id} onClose={() => setDialog(null)} onSaved={setData} />}
    </RecordRoute>
  );
}

export function AssignDialog({ t, onClose, onSaved }: { t: { id: number; ticket_number: string; staff: { id: number }[] }; onClose: () => void; onSaved: (t: T) => void }) {
  const [staff, setStaff] = useState<number[]>(t.staff.map((s) => s.id));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Give ${t.ticket_number} to staff`} size="md" submitLabel="Give ticket" onSubmit={async ({ idempotencyKey }) => { const r = await api.post<T>(`/admin/tickets/${t.id}/assign`, { staff }, { idempotencyKey }); onSaved(r.data); return r; }}>
      <Field label="Staff" required hint="One or two people. Both see the ticket and both count in the performance report."><StaffPair value={staff} onChange={setStaff} /></Field>
    </FormDialog>
  );
}

function AskItemsDialog({ id, onClose, onSaved }: { id: number; onClose: () => void; onSaved: (t: T) => void }) {
  const [lines, setLines] = useState<ItemLine[]>([blankItem()]);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Ask the store for items" size="lg" submitLabel="Ask the store" onSubmit={async ({ idempotencyKey }) => { const r = await api.post<T>(`/admin/tickets/${id}/ask-items`, { items: itemsBody(lines) }, { idempotencyKey }); onSaved(r.data); return r; }}>
      <ItemLines lines={lines} onChange={setLines} />
    </FormDialog>
  );
}

/** Every item is recovered, or has a reason why not: the same answers as on the phone. */
function RecoverDialog({ t, onClose, onSaved }: { t: T; onClose: () => void; onSaved: (t: T) => void }) {
  const [say, setSay] = useState<Record<number, { recovered: boolean | null; reason: string; mac: string }>>(() => Object.fromEntries(t.recovery.map((i) => [i.id, { recovered: null, reason: "", mac: i.mac }])));
  const set = (id: number, p: Partial<(typeof say)[number]>) => setSay((s) => ({ ...s, [id]: { ...s[id], ...p } }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Items to collect" size="lg" submitLabel="Save" description="The connection is disconnected when this is saved." onSubmit={async ({ idempotencyKey }) => { const r = await api.post<T>(`/admin/tickets/${t.id}/finish`, { items: t.recovery.map((i) => ({ id: i.id, ...say[i.id] })) }, { idempotencyKey }); onSaved(r.data); return r; }}>
      <ul className="divide-y rounded-lg border">{t.recovery.map((i) => (
        <li key={i.id} className="space-y-2 px-3 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-medium">{i.label}{(i.make || i.mac) && <small className="block text-xs font-normal text-muted-foreground">{[i.make, i.mac].filter(Boolean).join(" ")}</small>}</span>
            <SegmentedControl size="sm" ariaLabel={`${i.label} recovered`} value={say[i.id].recovered === null ? null : say[i.id].recovered ? "yes" : "no"} onChange={(v) => set(i.id, { recovered: v === "yes" })} options={[{ value: "yes", label: "Recovered" }, { value: "no", label: "Not recovered" }]} /></div>
          {say[i.id].recovered === false && <Input aria-label={`Reason for ${i.label}`} placeholder="Reason" value={say[i.id].reason} onChange={(e) => set(i.id, { reason: e.target.value })} />}
          {say[i.id].recovered && !i.mac && /ont|router/i.test(i.label) && <Input aria-label={`MAC of ${i.label}`} placeholder="MAC on it" value={say[i.id].mac} onChange={(e) => set(i.id, { mac: e.target.value.toUpperCase() })} />}
        </li>))}</ul>
    </FormDialog>
  );
}

/** The office recharged it in the portal: the month is given now, unpaid. */
function RechargeDialog({ t, onClose, onSaved }: { t: T; onClose: () => void; onSaved: (t: T) => void }) {
  const [form, setForm] = useState({ recharged_on: todayIso(), period_end: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Recharged in the portal" size="sm" submitLabel="Mark as recharged" onFieldErrors={setErrors} description={`${t.customer_name}, ${t.service} ${t.user_ref ?? ""}. ${t.recharge ? inr(t.recharge.amount) : ""} stays unpaid until the customer pays.`}
      onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = await api.post<T>(`/admin/tickets/${t.id}/finish`, form, { idempotencyKey }); onSaved(r.data); return r; }}>
      <Field label="Recharged on" required error={errors.recharged_on}><DateInput value={form.recharged_on} onChange={(recharged_on) => setForm({ ...form, recharged_on })} max={todayIso()} presets={["today", "yesterday"]} /></Field>
      <Field label="New end date in the portal" error={errors.period_end} hint="Left empty: worked out from the plan"><DateInput value={form.period_end} onChange={(period_end) => setForm({ ...form, period_end })} /></Field>
    </FormDialog>
  );
}

function NoteDialog({ id, onClose, onSaved }: { id: number; onClose: () => void; onSaved: (t: T) => void }) {
  const [note, setNote] = useState("");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Add note" size="sm" submitLabel="Save note" onSubmit={async ({ idempotencyKey }) => { const r = await api.post<T>(`/admin/tickets/${id}/notes`, { note }, { idempotencyKey }); onSaved(r.data); return r; }}>
      <Field label="Note" required><Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
    </FormDialog>
  );
}

async function sendPhoto(id: number, type: string, file: File): Promise<T> {
  const form = new FormData();
  form.append("type", type);
  form.append("photo", await compressImage(file));
  return (await api.post<T>(`/admin/tickets/${id}/photos`, form)).data;
}

function AddPhoto({ id, onSaved }: { id: number; onSaved: (t: T) => void }) {
  const [busy, setBusy] = useState("");
  const pick = async (type: string, file: File) => { setBusy(type); try { onSaved(await sendPhoto(id, type, file)); } catch (e) { toast.error(errorMessage(e)); } setBusy(""); };
  return <div className="flex flex-wrap gap-2 [&_label]:min-h-8 [&_label]:border [&_label]:px-3 [&_label]:py-1 [&_label]:text-xs [&_svg]:h-4 [&_svg]:w-4">{(["issue", "power"] as const).map((k) => <PhotoInput key={k} label={k === "issue" ? "Issue photo" : "Power photo"} busy={busy === k} camera={false} onPick={(f) => void pick(k, f)} />)}</div>;
}

/** The office finishes a job for somebody whose phone is not working. The same two photos are needed. */
function FinishDialog({ t, onClose, onSaved }: { t: T; onClose: () => void; onSaved: (t: T) => void }) {
  const [form, setForm] = useState({ result: "full" as "full" | "temporary", power_reading: "", found: "", temp_reason: "", temp_date: addDaysIso(todayIso(), 1) ?? "", items_reason: "replacement" });
  const held = useFetch<Held[]>(t.kind === "issue" ? `/admin/tickets/${t.id}/held` : null).data ?? [];
  const [used, setUsed] = useState<Used>({}); const [extra, setExtra] = useState<ItemLine[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  const have = new Set(t.photos.filter((p) => p.this_visit && !p.removed).map((p) => p.type));
  const issue = t.kind === "issue";
  const missing = issue ? (["issue", "power"] as const).filter((k) => !have.has(k)) : [];
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Finish ${t.ticket_number}`} size="md" submitLabel={!issue ? "Mark as done" : form.result === "full" ? "Fixed fully" : "Save temporary fix"} disabled={missing.length > 0} onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = await api.post<T>(`/admin/tickets/${t.id}/finish`, { ...form, items: [...usedBody(held, used), ...itemsBody(extra)] }, { idempotencyKey }); onSaved(r.data); return r; }}>
      {missing.length > 0 && <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">Add the {missing.map((m) => (m === "issue" ? "issue photo" : "power photo")).join(" and the ")} first (Photos, on the ticket).</p>}
      {issue && <Field label="Result" required><SegmentedControl ariaLabel="Result" value={form.result} onChange={(result) => set({ result })} options={[{ value: "full", label: "Fixed fully" }, { value: "temporary", label: "Temporary fix" }]} /></Field>}
      {issue && <Field label="Power reading" required error={errors.power_reading}><Input value={form.power_reading} onChange={(e) => set({ power_reading: e.target.value })} placeholder="-21" className="max-w-[9rem]" /></Field>}
      <Field label={issue ? "What was wrong" : "What was done"} required={issue} error={errors.found}><Input value={form.found} onChange={(e) => set({ found: e.target.value })} /></Field>
      {issue && form.result === "temporary" && <>
        <Field label="Why is it temporary?" required error={errors.temp_reason}><Input value={form.temp_reason} onChange={(e) => set({ temp_reason: e.target.value })} /></Field>
        <Field label="Finish on" required error={errors.temp_date}><DateInput value={form.temp_date} onChange={(temp_date) => set({ temp_date })} min={addDaysIso(todayIso(), 1) ?? undefined} presets={["tomorrow"]} /></Field>
      </>}
      {issue && <section className="space-y-2"><p className="text-sm text-muted-foreground">Items used</p><HeldLines held={held} used={used} onChange={setUsed} />
        {usedOnt(held, used) && <SegmentedControl ariaLabel="Why it was changed" value={form.items_reason} onChange={(items_reason) => set({ items_reason })} options={[{ value: "replacement", label: "Replacement" }, { value: "epon_gpon", label: "EPON to GPON" }]} />}
        <ItemLines counted lines={extra} onChange={setExtra} addLabel="Used something else" /></section>}
    </FormDialog>
  );
}
