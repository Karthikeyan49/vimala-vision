import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeftRight, CalendarDays, IndianRupee, MapPin, Package, Phone, UserPlus, UserRound, UsersRound, Wifi } from "lucide-react";
import { toast } from "sonner";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { RecordRoute } from "@/components/erp/recordSurface";
import { FormDialog } from "@/components/erp/FormDialog";
import { blankItem, HeldLines, ItemLines, itemsBody, usedBody, usedOnt, type Held, type ItemLine, type Used } from "@/components/erp/ItemLines";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { Pipeline, type Step } from "@/components/erp/Pipeline";
import { StaffPair } from "@/components/erp/Pickers";
import { DateInput, FieldGroup, LocationInput, mapsLink, MoneyInput, NumberStepper, SegmentedControl } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { askReason } from "@/lib/confirm";
import { formatDate, formatDateTime, formatQty, inr, todayIso } from "@/lib/format";
import { userRefLabel } from "@/lib/service";
import { payWord } from "@/lib/money";
import { JOB, stepWord, type JobDetail, type JobKind } from "./jobTypes";

function steps(j: JobDetail): Step[] {
  const order = JOB[j.kind].steps; const at = order.findIndex(([k]) => k === j.status);
  const when: Record<string, string | null> = { application: j.created_at, allotted: j.allotted_at, materials: j.materials_at, installed: j.installed_at, moved: j.installed_at, active: j.active_at };
  return order.map(([k, title], i) => ({ key: k, title, detail: when[k] ? formatDateTime(when[k]) : undefined, state: j.status === "cancelled" ? (when[k] ? "done" : "stopped") : i <= at ? "done" : i === at + 1 ? "current" : "todo" }));
}

function JobPage({ kind }: { kind: JobKind }) {
  const id = Number(useParams().id);
  const J = JOB[kind]; const isNew = kind === "new";
  const { canEdit, modules } = useAuth();
  const { data: j, loading, error, setData } = useRecord<JobDetail>(J.api, id);
  const [dialog, setDialog] = useState<"allot" | "items" | "install" | "activate" | null>(null);
  const [busy, setBusy] = useState(false);
  const edit = canEdit(J.module); const has = (m: string) => !modules || modules.includes(m);
  const open = !!j && !["active", "moved", "cancelled"].includes(j.status);
  const act = async (path: string, body: unknown = {}) => { setBusy(true); try { const r = await api.post<JobDetail>(`${J.api}/${id}/${path}`, body); setData(r.data); if (r.message) toast.success(r.message); } catch (e) { toast.error(errorMessage(e)); } setBusy(false); };
  const cancel = async () => { const reason = await askReason({ title: isNew ? "Cancel this application?" : "Cancel this shifting?", submit: isNew ? "Cancel application" : "Cancel shifting", destructive: true }); if (reason) void act("cancel", { reason }); };
  const asked = j?.indents.some((i) => i.status === "requested");
  const next = !j || !edit || !open ? null
    : j.status === "application" ? <NextStepBanner step={{ title: "Choose who goes", detail: "One or two people, and the visit date.", action: null }} action={<Button size="sm" disabled={busy} onClick={() => setDialog("allot")}>Give to staff</Button>} />
    : j.status === "allotted" ? <NextStepBanner step={asked ? { title: "Waiting for the store", detail: `${j.indents.filter((i) => i.status === "requested").map((i) => i.indent_no).join(", ")} is not given out yet.`, action: null } : { title: "Items for this job", detail: "Ask the store for them, or go on when the staff have them already.", action: null }}
        action={<>{!asked && <Button size="sm" disabled={busy} onClick={() => setDialog("items")}>Ask for items</Button>}<Button size="sm" variant="outline" disabled={busy} onClick={() => void act("have-materials")}>Staff have the items</Button></>} />
    : j.status === "materials" ? <NextStepBanner step={{ title: isNew ? "Save the installation" : "Save the move", detail: "Map location, power level, make and MAC are all needed.", action: null }} action={<Button size="sm" disabled={busy} onClick={() => setDialog("install")}>{isNew ? "Installation record" : "Finish shifting"}</Button>} />
    : <NextStepBanner step={{ title: "Make it active", detail: "When the provider's portal shows the user ID and the plan.", action: null }} action={<Button size="sm" disabled={busy} onClick={() => setDialog("activate")}>Make active</Button>} />;

  return (
    <RecordRoute backTo={J.url} backLabel={J.title}>
      <RecordDrawer open onOpenChange={() => undefined} loading={loading && !j} error={error} icon={isNew ? UserPlus : ArrowLeftRight} title={j?.customer_name ?? J.one} eyebrow={j?.job_no} badge={j && <StatusBadge value={j.status} label={stepWord(kind, j.status)} />} subtitle={j && `${j.service}${j.user_ref ? ` ${j.user_ref}` : ""}${j.offer ? ` · ${j.offer}` : ""}`}
        facts={j ? [{ icon: UserRound, label: "Customer", value: j.customer_code, href: has("customers") ? `/customers/${j.customer_id}` : undefined }, { icon: Phone, label: "Mobile", value: j.customer_phone, href: `tel:${j.customer_phone}` }, { icon: CalendarDays, label: "Visit date", value: j.visit_on ? formatDate(j.visit_on) : null }, { icon: MapPin, label: j.latitude !== null ? "Open map" : "Area", value: j.hub_name ?? (j.latitude !== null ? "Map" : null), href: j.latitude !== null ? mapsLink(j) : undefined }] : undefined}
        actions={j && edit && open && <>{j.status !== "installed" && <Button variant="outline" onClick={() => void cancel()}>{isNew ? "Cancel application" : "Cancel shifting"}</Button>}
          {j.status !== "installed" && <Button variant="outline" onClick={() => setDialog("allot")}><UsersRound className="h-4 w-4" /> {j.staff.length ? "Change staff" : "Give to staff"}</Button>}{["materials", "allotted"].includes(j.status) && <Button variant="outline" onClick={() => setDialog("items")}><Package className="h-4 w-4" /> Ask for items</Button>}</>}
        figures={j ? [
          isNew ? { label: "Plan", value: j.plan_name || inr(j.amount), sub: `${inr(j.amount)} for ${j.months} month${j.months === 1 ? "" : "s"}`, icon: Wifi } : { label: "Used again", value: j.reused.length, sub: j.reused.join(", ") || "Nothing chosen", icon: Package },
          isNew ? { label: "Advance paid", value: inr(j.advance), sub: j.bills.map((b) => `${b.receipt_no}, ${payWord(b.method)}`).join(" · ") || "No advance", icon: IndianRupee } : { label: "Power level", value: j.power_level || "—", sub: j.power_level ? "At the new address" : "Not read yet" },
          { label: "Materials", value: j.materials.length, sub: asked ? "Asked from the store" : j.materials.length ? "Used here" : "None yet", icon: Package }, { label: "Staff", value: j.staff.length ? j.staff.map((s) => s.name).join(", ") : "Nobody yet", sub: j.staff.map((s) => s.phone).join(" · ") || undefined, icon: UsersRound, tone: j.staff.length ? "default" : "warn" },
        ] : undefined} next={next}>
        {j && <>
          {j.status === "cancelled" && <p className="rounded-lg border bg-muted px-4 py-3 text-sm">Cancelled: {j.cancel_reason}</p>}
          <Pipeline title="Progress" label={`${J.one} progress`} steps={steps(j)} />
          {!isNew && <DrawerSection title="Old and new address" aside={false}><Facts cols={2} items={[["Old address", j.old_address], ["New address", [j.address, j.hub_name].filter(Boolean).join(", ")]]} /></DrawerSection>}
          <DrawerSection title="Materials" aside={false}>
            <MiniTable rows={[...j.indents.filter((i) => i.status === "requested").map((i) => ({ id: `i${i.id}`, name: i.items ?? "", mac: i.indent_no, qty: "", status: "requested" })), ...j.materials.map((m) => ({ id: `m${m.id}`, name: m.name, mac: m.mac ?? "", qty: `${formatQty(Number(m.qty))} ${m.uom}`, status: m.status }))]} empty="Nothing asked for or used yet"
              columns={[{ label: "Item", render: (m) => <>{m.name}{m.mac && <small className="block text-xs text-muted-foreground">{m.mac}</small>}</> }, { label: "Quantity", align: "right", render: (m) => m.qty || "—" }, { label: "Status", render: (m) => <StatusBadge value={m.status} label={m.status === "approved" ? "Used" : m.status === "pending" ? "Waiting for the store" : "Asked from the store"} /> }]} />
          </DrawerSection>
          {j.bills.length > 0 && <DrawerSection title="Advance" aside={false}><MiniTable rows={j.bills} columns={[{ label: "Bill", render: (b) => (has("collections") ? <Link className="whitespace-nowrap text-primary hover:underline" to={`/collections/${b.id}`}>{b.receipt_no}</Link> : b.receipt_no) }, { label: "Date", render: (b) => formatDate(b.collected_on) }, { label: "Paid by", render: (b) => payWord(b.method) }, { label: "Amount", align: "right", render: (b) => inr(b.amount) }]} /></DrawerSection>}
          <Facts title="Details" cols={2} items={[["Installation address", isNew ? j.address : null], ["Make", j.make], ["MAC", j.mac], ["EPON or GPON", j.technology], ["Power level", isNew ? j.power_level : null], [userRefLabel(j.service), j.user_ref], ["Plan ends", j.plan_end ? formatDate(j.plan_end) : null], ["Note", j.note]]} />
          <DrawerSection title="History"><ol className="space-y-3 text-sm">{j.history.map((h) => <li key={h.id}><p>{h.note}</p><p className="text-xs text-muted-foreground">{formatDateTime(h.created_at)}{h.done_by && ` · ${h.done_by}`}</p></li>)}</ol></DrawerSection>
        </>}
      </RecordDrawer>
      {j && dialog === "allot" && <AllotDialog j={j} url={`${J.api}/${id}`} onClose={() => setDialog(null)} onSaved={setData} />}
      {j && dialog === "items" && <ItemsDialog url={`${J.api}/${id}`} mayGive={canEdit("indents")} onClose={() => setDialog(null)} onSaved={setData} />}
      {j && dialog === "install" && <InstallDialog j={j} url={`${J.api}/${id}`} onClose={() => setDialog(null)} onSaved={setData} />}
      {j && dialog === "activate" && <ActivateDialog j={j} url={`${J.api}/${id}`} onClose={() => setDialog(null)} onSaved={setData} />}
    </RecordRoute>
  );
}

type Dialog = { url: string; onClose: () => void; onSaved: (j: JobDetail) => void };

function AllotDialog({ j, url, onClose, onSaved }: Dialog & { j: JobDetail }) {
  const [form, setForm] = useState({ staff: j.staff.map((s) => s.id), visit_on: j.visit_on ?? "" });
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Give to staff" submitLabel="Save" size="md" onSubmit={async ({ idempotencyKey }) => { const r = await api.post<JobDetail>(`${url}/allot`, form, { idempotencyKey }); onSaved(r.data); return r; }}>
      <Field label="Staff" required><StaffPair value={form.staff} onChange={(staff) => setForm({ ...form, staff })} /></Field>
      <Field label="Visit date"><DateInput value={form.visit_on} onChange={(visit_on) => setForm({ ...form, visit_on })} presets={["today", "tomorrow"]} /></Field>
    </FormDialog>
  );
}

function ItemsDialog({ url, mayGive, onClose, onSaved }: Dialog & { mayGive: boolean }) {
  const [lines, setLines] = useState<ItemLine[]>([blankItem()]);
  const [how, setHow] = useState("ask");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Items for this job" submitLabel={how === "give" ? "Give out" : "Ask the store"} size="xl" description="The store sees it under Indents and gives the items out. The stock goes down then." onSubmit={async ({ idempotencyKey }) => { const r = await api.post<JobDetail>(`${url}/ask-materials`, { items: itemsBody(lines), issue: how === "give" }, { idempotencyKey }); onSaved(r.data); return r; }}>
      {mayGive && <SegmentedControl ariaLabel="Ask or give" value={how} onChange={setHow} options={[{ value: "ask", label: "Ask the store" }, { value: "give", label: "Give out now" }]} />}
      <ItemLines lines={lines} onChange={setLines} units={how === "give"} />
    </FormDialog>
  );
}

/** Map location, power level, make, MAC and what was used. The office writes it when the phone could not. */
function InstallDialog({ j, url, onClose, onSaved }: Dialog & { j: JobDetail }) {
  const held = useFetch<Held[]>(`${url}/held`).data ?? [];
  const [form, setForm] = useState({ latitude: j.kind === "new" ? j.latitude : j.latitude, longitude: j.longitude, power_level: "", make: j.kind === "shifting" ? j.current_make : "", mac: j.kind === "shifting" ? j.current_mac : "", technology: j.technology });
  const [used, setUsed] = useState<Used>({});
  const [extra, setExtra] = useState<ItemLine[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  const ont = usedOnt(held, used);
  useEffect(() => { if (ont) setForm((f) => ({ ...f, make: ont.make, mac: ont.mac })); }, [ont]);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={j.kind === "new" ? "Installation record" : "Finish shifting"} submitLabel={j.kind === "new" ? "Save installation" : "Save the move"} size="lg" onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = await api.post<JobDetail>(`${url}/install`, { ...form, items: [...usedBody(held, used), ...itemsBody(extra)] }, { idempotencyKey }); onSaved(r.data); return r; }}>
      <FieldGroup title="Items used" cols={1}><HeldLines held={held} used={used} onChange={setUsed} />
        <ItemLines counted lines={extra} onChange={setExtra} addLabel="Used something else" />{extra.length > 0 && <p className="text-xs text-muted-foreground">Items that are not in the staff's name wait for the store's approval.</p>}</FieldGroup>
      <FieldGroup title="Record">
        <Field label="Map location" required error={errors.latitude} className="sm:col-span-2"><LocationInput value={form} onChange={set} /></Field>
        <Field label="Power level" required error={errors.power_level}><Input value={form.power_level} onChange={(e) => set({ power_level: e.target.value })} placeholder="-21" inputMode="text" /></Field>
        <Field label="EPON or GPON"><SegmentedControl ariaLabel="EPON or GPON" value={form.technology || null} onChange={(technology) => set({ technology })} options={[{ value: "EPON", label: "EPON" }, { value: "GPON", label: "GPON" }]} /></Field>
        <Field label="Make" required error={errors.make}><Input value={form.make} disabled={!!ont?.make} onChange={(e) => set({ make: e.target.value })} /></Field>
        <Field label="MAC" required error={errors.mac}><Input value={form.mac} disabled={!!ont} onChange={(e) => set({ mac: e.target.value.toUpperCase() })} placeholder="A0:B1:C2:D3:E4:F5" autoComplete="off" /></Field>
      </FieldGroup>
    </FormDialog>
  );
}

function ActivateDialog({ j, url, onClose, onSaved }: Dialog & { j: JobDetail }) {
  const [form, setForm] = useState({ user_ref: j.user_ref ?? "", plan_start: todayIso(), months: String(j.months), amount: String(j.amount || "") });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  const rest = Math.max(0, j.advance - (Number(form.amount) || 0)); const due = Math.max(0, (Number(form.amount) || 0) - j.advance);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Make active" submitLabel="Make active" size="md" onFieldErrors={setErrors} onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = await api.post<JobDetail>(`${url}/activate`, form, { idempotencyKey }); onSaved(r.data); return r; }}>
      <FieldGroup>
        <Field label={userRefLabel(j.service)} required error={errors.user_ref} hint="As the provider's portal shows it"><Input autoFocus value={form.user_ref} onChange={(e) => set({ user_ref: e.target.value })} autoComplete="off" /></Field>
        <Field label="Plan start" required error={errors.plan_start}><DateInput value={form.plan_start} onChange={(plan_start) => set({ plan_start })} presets={["today", "yesterday"]} /></Field>
        <Field label="Paid for" required error={errors.months}><NumberStepper value={form.months} onChange={(months) => set({ months })} uom="months" min={1} max={36} /></Field>
        <Field label="First recharge" required error={errors.amount}><MoneyInput value={form.amount} onChange={(amount) => set({ amount })} /></Field>
      </FieldGroup>
      <p className="text-sm text-muted-foreground">{j.advance > 0 ? `The advance of ${inr(j.advance)} pays it. ${rest > 0 ? `${inr(rest)} stays as the installation charge.` : due > 0 ? `${inr(due)} is still to be collected.` : ""}` : `${inr(due)} is to be collected.`}</p>
    </FormDialog>
  );
}

export default function NewConnectionPage() { return <JobPage kind="new" />; }
export function ShiftingPage() { return <JobPage kind="shifting" />; }
