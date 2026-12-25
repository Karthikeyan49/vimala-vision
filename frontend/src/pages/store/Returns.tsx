import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Barcode, Plus, Ticket, Undo2, UserCog, UserRound, Wrench } from "lucide-react";
import { toast } from "sonner";
import { Screen, TabbedList } from "@/components/erp/Screen";
import { DrawerSection, Facts, RecordDrawer } from "@/components/erp/RecordDrawer";
import { RecordRoute } from "@/components/erp/recordSurface";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormPage } from "@/components/erp/FormPage";
import { FormSummary } from "@/components/erp/FormSections";
import { HeldLines, usedBody, type Held, type Used } from "@/components/erp/ItemLines";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { Pipeline, type Step } from "@/components/erp/Pipeline";
import { RecordPicker, type LookupOption } from "@/components/erp/Pickers";
import { FieldGroup, MoneyInput, NumberStepper, SegmentedControl } from "@/components/forms";
import { Field, NativeSelect } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { ListTabs } from "@/components/list/ListTabs";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { days, formatDate, formatDateTime, formatQty, inr } from "@/lib/format";
import { UnitTrail, type UnitEvent } from "./UnitTrail";

type Status = "pending" | "in_stock" | "in_service" | "exchanged" | "scrapped";
interface Ret {
  id: number; return_no: string; status: Status; reason: string; item_name: string; make: string; mac: string; qty: number; uom: string; product_id: number | null; product_name: string | null; serialised: boolean | null; machine_id: number | null; employee_id: number | null; staff: string | null; customer_id: number | null; customer_name: string | null; service: string | null; user_ref: string | null;
  ticket_id: number | null; ticket_number: string | null; condition: string; received_mac: string; mac_differs: boolean; received_at: string | null; receiver: string | null; vendor_id: number | null; vendor_name: string | null; sent_on: string | null; amount: number; half_price: number; done_on: string | null; note: string; created_at: string; days: number;
}
const WHY = [{ value: "replacement", label: "Replacement" }, { value: "epon_gpon", label: "EPON to GPON" }, { value: "recovery", label: "Recovery" }, { value: "shifting", label: "Shifting" }, { value: "other", label: "Other" }];
const why = (v: string) => WHY.find((w) => w.value === v)?.label ?? v;
const CONDITION: Record<string, string> = { working: "Working", not_working: "Not working", damaged: "Damaged" };
export const returnStatus = (s: Status) => ({ pending: { value: "pending", label: "Return pending" }, in_stock: { value: "in_stock", label: "Back in stock" }, in_service: { value: "in_service", label: "In service" }, exchanged: { value: "exchanged", label: "Exchanged" }, scrapped: { value: "scrapped", label: "Scrapped" } })[s];
const fetchReturns = listFetcher<Ret, { counts: Record<string, number> }>("/admin/returns");

/** What has to come back, and what became of it. */
export default function Returns() {
  const { canEdit } = useAuth(); const edit = canEdit("returns");
  const list = useServerList(fetchReturns, { defaultSort: "number", defaultDir: "desc", filterKeys: ["status", "employee_id", "reason"], tabKeys: ["status"], defaultFilters: { status: "pending" }, byService: false });
  const [take, setTake] = useState<Ret | null>(null); const [unused, setUnused] = useState(false); const n = (k: string) => list.summary?.counts[k] ?? 0;
  return (
    <Screen code="SR-04" title="Returns" description="When a replacement goes out, the old item is in the technician's name until the store receives it. Then it is serviced and used again, exchanged, or scrapped."
      actions={<>{edit && <Button asChild><Link to="/returns/new"><Plus className="h-4 w-4" /> Add return</Link></Button>}{canEdit("indents") && <Button variant="outline" onClick={() => setUnused(true)}>Unused items back</Button>}
        <ListExport list={list} spec={{ key: "returns", title: "Returns", columns: [["no", "Return", (r) => r.return_no], ["item", "Item", (r) => r.item_name], ["make", "Make", (r) => r.make], ["mac", "MAC", (r) => r.mac], ["staff", "Staff", (r) => r.staff], ["customer", "Customer", (r) => r.customer_name], ["why", "Reason", (r) => why(r.reason)], ["days", "Days", (r) => r.days], ["status", "Status", (r) => returnStatus(r.status).label]] }} /></>}>
      <TabbedList>
        <ListTabs ariaLabel="Returns" value={list.filters.status} onValueChange={(v) => list.setFilter("status", v)} tabs={[{ value: "pending", label: "Return pending", count: n("pending") }, { value: "in_service", label: "In service", count: n("in_service") }, { value: "done", label: "Finished", count: n("done") }, { value: "all", label: "All" }]} />
        <ListShell list={list} rowHref={(r) => `/returns/${r.id}`} searchPlaceholder="Item, MAC, customer or ticket…" itemLabel="returns" empty={list.filters.status === "pending" ? "Nothing is waiting to come back" : "No returns here"} rowLabel={(r) => r.return_no}
          mainFilter={<RecordPicker kind="staff" aria-label="Staff" value={list.filters.employee_id} clearLabel="All staff" onChange={(o) => list.setFilter("employee_id", o?.value ?? "")} />} moreFilters={<Field label="Reason"><NativeSelect value={list.filters.reason} placeholder="All" onChange={(v) => list.setFilter("reason", v)} options={WHY} /></Field>}
          columns={[
            { key: "item", label: "Item", sortKey: "item", render: (r) => <><span className="font-medium text-foreground">{r.item_name}</span><small className="block text-xs text-muted-foreground">{r.mac ? [r.make, r.mac].filter(Boolean).join(" ") : `${formatQty(r.qty)} ${r.uom}`}</small></> },
            { key: "staff", label: "Staff", sortKey: "staff", render: (r) => r.staff ?? "—" }, { key: "customer", label: "Customer", sortKey: "customer", render: (r) => <>{r.customer_name ?? "—"}{r.ticket_number && <small className="block text-xs text-muted-foreground">{r.ticket_number}</small>}</> },
            { key: "why", label: "Reason", render: (r) => why(r.reason) }, { key: "since", label: "Since", sortKey: "number", minor: true, render: (r) => <>{formatDate(r.created_at)}<small className={r.status === "pending" && r.days > 3 ? "block text-xs text-destructive" : "block text-xs text-muted-foreground"}>{r.days ? days(r.days) : "Today"}</small></> },
            { key: "status", label: "Status", render: (r) => (r.status === "pending" && edit ? <Button size="sm" onClick={(e) => { e.stopPropagation(); setTake(r); }}>Receive</Button> : <StatusBadge {...returnStatus(r.status)} />) },
          ]} />
      </TabbedList>
      {take && <ReceiveDialog ret={take} onClose={() => setTake(null)} onSaved={() => list.reload()} />}
      {unused && <UnusedDialog onClose={() => setUnused(false)} />}
    </Screen>
  );
}

const NEXT = [{ value: "in_stock", label: "Back on the shelf" }, { value: "in_service", label: "Send to service" }, { value: "exchanged", label: "Exchange at half price" }, { value: "scrapped", label: "Scrap" }] as const;

/** Condition, what to do next, and what that needs. */
function NextFields({ form, set, ret, errors, choices }: { form: { condition: string; next: string; vendor_id: number | null; amount: string; product_id: number | null; note: string }; set: (p: Partial<typeof form>) => void; ret: Pick<Ret, "product_id" | "half_price">; errors: Record<string, string>; choices: readonly { value: string; label: string }[] }) {
  return (
    <>
      <Field label="What happens next" required error={errors.next} className="sm:col-span-2"><SegmentedControl ariaLabel="What happens next" value={form.next || null} onChange={(next) => set({ next, amount: next === "exchanged" && !form.amount && ret.half_price ? String(ret.half_price) : form.amount })} options={choices.map((c) => ({ ...c, disabled: c.value === "in_stock" && !!form.condition && form.condition !== "working" }))} /></Field>
      {form.next === "in_stock" && !ret.product_id && <Field label="Which item of the store" required error={errors.product_id} hint="It has no record in the store yet" className="sm:col-span-2"><RecordPicker kind="item" value={form.product_id} onChange={(o) => set({ product_id: o ? Number(o.value) : null })} /></Field>}
      {["in_service", "exchanged"].includes(form.next) && <Field label={form.next === "exchanged" ? "Supplier" : "Service centre"} required={form.next === "exchanged"} error={errors.vendor_id}><RecordPicker kind="supplier" value={form.vendor_id} onChange={(o) => set({ vendor_id: o ? Number(o.value) : null })} /></Field>}
      {form.next === "exchanged" && <Field label="Amount given for it" error={errors.amount} hint={ret.half_price ? `Half the buying price is ${inr(ret.half_price)}. It goes on the supplier's account.` : "It goes on the supplier's account"}><MoneyInput value={form.amount} onChange={(amount) => set({ amount })} /></Field>}
      <Field label="Note" className="sm:col-span-2"><Textarea rows={2} value={form.note} onChange={(e) => set({ note: e.target.value })} /></Field>
    </>
  );
}
const start = () => ({ condition: "", next: "", received_mac: "", vendor_id: null as number | null, amount: "", product_id: null as number | null, note: "" });

function ReceiveDialog({ ret, onClose, onSaved }: { ret: Ret; onClose: () => void; onSaved: (r: Ret) => void }) {
  const [form, setForm] = useState(start); const [errors, setErrors] = useState<Record<string, string>>({}); const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Receive ${ret.item_name}`} description={[ret.staff && `From ${ret.staff}`, ret.customer_name && `of ${ret.customer_name}`].filter(Boolean).join(", ")} submitLabel="Receive" size="lg" disabled={!form.condition || !form.next} onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey, confirmed }) => { setErrors({}); const r = await api.post<Ret>(`/admin/returns/${ret.id}/receive`, { ...form, confirm: confirmed }, { idempotencyKey }); onSaved(r.data); return r; }}>
      <FieldGroup>
        {(ret.mac || /ont|router/i.test(ret.item_name)) && <Field label="MAC on the item" required={!!ret.mac} error={errors.received_mac} hint={ret.mac ? `Expected ${ret.mac}. Read it off the item.` : "Read it off the item"} className="sm:col-span-2"><Input autoFocus value={form.received_mac} onChange={(e) => set({ received_mac: e.target.value.toUpperCase() })} placeholder="A0:B1:C2:D3:E4:F5" autoComplete="off" /></Field>}
        <Field label="Condition" required error={errors.condition} className="sm:col-span-2"><SegmentedControl ariaLabel="Condition" value={form.condition || null} onChange={(condition) => set({ condition, next: condition !== "working" && form.next === "in_stock" ? "" : form.next })} options={Object.entries(CONDITION).map(([value, label]) => ({ value, label }))} /></Field>
        <NextFields form={form} set={set} ret={ret} errors={errors} choices={NEXT} />
      </FieldGroup>
    </FormDialog>
  );
}

function BackDialog({ ret, onClose, onSaved }: { ret: Ret; onClose: () => void; onSaved: (r: Ret) => void }) {
  const [form, setForm] = useState(start); const [errors, setErrors] = useState<Record<string, string>>({}); const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Back from service" submitLabel="Save" size="lg" disabled={!form.next} onFieldErrors={setErrors} onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = await api.post<Ret>(`/admin/returns/${ret.id}/back`, form, { idempotencyKey }); onSaved(r.data); return r; }}>
      <FieldGroup><NextFields form={form} set={set} ret={ret} errors={errors} choices={NEXT.filter((x) => x.value !== "in_service")} /></FieldGroup>
      <p className="text-xs text-muted-foreground">A service charge is written under Expenses.</p>
    </FormDialog>
  );
}

/** What a technician did not use goes straight back on the shelf. */
function UnusedDialog({ onClose }: { onClose: () => void }) {
  const [staff, setStaff] = useState<number | null>(null); const [used, setUsed] = useState<Used>({}); const held = useFetch<Held[]>(staff ? `/admin/indents/held/${staff}` : null).data;
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Unused items back" submitLabel="Take back" size="md" disabled={!held || !usedBody(held, used).length} onSubmit={async ({ idempotencyKey }) => api.post("/admin/indents/hand-back", { employee_id: staff, items: usedBody(held ?? [], used) }, { idempotencyKey })}>
      <Field label="Staff" required><RecordPicker kind="staff" value={staff} onChange={(o) => { setStaff(o ? Number(o.value) : null); setUsed({}); }} /></Field>
      {held && <HeldLines held={held} used={used} onChange={setUsed} />}
    </FormDialog>
  );
}

/** Staff, customer, item, make, MAC, condition, what to do next. */
export function ReturnForm() {
  const navigate = useNavigate(); const [errors, setErrors] = useState<Record<string, string>>({}); const [item, setItem] = useState<LookupOption | null>(null); const [names, setNames] = useState({ staff: "", customer: "" });
  const [form, setForm] = useState({ ...start(), employee_id: null as number | null, connection_id: null as number | null, make: "", mac: "", qty: "1", reason: "other" }); const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  return (
    <FormPage title="New return" icon={Undo2} backTo="/returns" backLabel="Returns" submitLabel="Save return" onCancel={() => navigate("/returns")} onFieldErrors={setErrors} disabled={!form.condition || !form.next}
      onSubmit={async ({ idempotencyKey, confirmed }) => { setErrors({}); const r = await api.post<Ret>("/admin/returns", { ...form, received_mac: form.mac, receive: true, confirm: confirmed }, { idempotencyKey }); setTimeout(() => navigate(`/returns/${r.data.id}`, { replace: true }), 0); return r; }}
      summary={<FormSummary rows={[{ label: "Item", value: item?.label ?? "—" }, { label: "MAC", value: form.mac || "—" }, { label: "Customer", value: names.customer || "—" }, { label: "Staff", value: names.staff || "—" }, { label: "Next", value: NEXT.find((n) => n.value === form.next)?.label ?? "—", strong: true }]} />}>
      <FieldGroup title="Who brought it"><Field label="Staff" error={errors.employee_id}><RecordPicker kind="staff" value={form.employee_id} clearLabel={form.employee_id ? "Nobody" : undefined} placeholder="The customer came" onChange={(o) => { set({ employee_id: o ? Number(o.value) : null }); setNames((n) => ({ ...n, staff: o?.label ?? "" })); }} /></Field>
        <Field label="Customer" error={errors.connection_id}><RecordPicker kind="connection" create={false} params={{ all: 1 }} value={form.connection_id} clearLabel={form.connection_id ? "Not known" : undefined} placeholder="Not known" onChange={(o) => { set({ connection_id: o ? Number(o.value) : null, make: form.make || (o?.make ?? ""), mac: form.mac || (o?.mac ?? "") }); setNames((n) => ({ ...n, customer: o?.label ?? "" })); }} /></Field></FieldGroup>
      <FieldGroup title="Item"><Field label="Item" required error={errors.product_id}><RecordPicker kind="item" value={form.product_id} onChange={(o) => { setItem(o); set({ product_id: o ? Number(o.value) : null }); }} /></Field><Field label="Reason" required><NativeSelect value={form.reason} onChange={(reason) => set({ reason })} options={WHY} /></Field>
        {item?.serialised ? <><Field label="Make"><Input value={form.make} onChange={(e) => set({ make: e.target.value })} /></Field><Field label="MAC" required error={errors.mac}><Input value={form.mac} onChange={(e) => set({ mac: e.target.value.toUpperCase() })} placeholder="A0:B1:C2:D3:E4:F5" /></Field></> : <Field label="Quantity" required error={errors.qty}><NumberStepper value={form.qty} onChange={(qty) => set({ qty })} uom={item?.unit ?? null} min={0} allowDecimal /></Field>}</FieldGroup>
      <FieldGroup title="Condition and next step"><Field label="Condition" required className="sm:col-span-2"><SegmentedControl ariaLabel="Condition" value={form.condition || null} onChange={(condition) => set({ condition })} options={Object.entries(CONDITION).map(([value, label]) => ({ value, label }))} /></Field><NextFields form={form} set={set} ret={{ product_id: form.product_id ?? 1, half_price: item?.price ? Number(item.price) / 2 : 0 }} errors={errors} choices={NEXT} /></FieldGroup>
    </FormPage>
  );
}

export function ReturnPage() {
  const id = Number(useParams().id); const { canEdit, modules } = useAuth(); const edit = canEdit("returns"); const has = (m: string) => !modules || modules.includes(m);
  const { data: r, loading, error, setData, reload } = useRecord<Ret & { history: UnitEvent[] }>("/admin/returns", id); const [dialog, setDialog] = useState<"take" | "back" | null>(null);
  const saved = () => void reload().catch((e) => toast.error(errorMessage(e)));
  const at = !r ? 0 : r.status === "pending" ? 1 : r.status === "in_service" ? 2 : 3;
  const steps: Step[] = !r ? [] : [{ key: "a", title: "Taken back", state: "done", detail: formatDateTime(r.created_at) }, { key: "r", title: "Store received", state: at > 1 ? "done" : "current", detail: r.received_at ? formatDateTime(r.received_at) : undefined }, ...(r.sent_on ? [{ key: "s", title: "In service", state: at > 2 ? "done" : "current", detail: formatDate(r.sent_on) } as Step] : []), { key: "d", title: at === 3 ? returnStatus(r.status).label : "Finished", state: at === 3 ? "done" : "todo", detail: r.done_on ? formatDate(r.done_on) : undefined }];
  return (
    <RecordRoute backTo="/returns" backLabel="Returns">
      <RecordDrawer open onOpenChange={() => undefined} loading={loading && !r} error={error} icon={Undo2} title={r?.item_name ?? "Return"} eyebrow={r?.return_no} badge={r && <StatusBadge {...returnStatus(r.status)} />} subtitle={r && why(r.reason)}
        facts={r ? [{ icon: Barcode, label: "Make and MAC", value: [r.make, r.mac].filter(Boolean).join(" ") }, { icon: UserCog, label: "Staff", value: r.staff }, { icon: UserRound, label: "Customer", value: r.customer_name, href: r.customer_id && has("customers") ? `/customers/${r.customer_id}` : undefined }, { icon: Ticket, label: "Ticket", value: r.ticket_number, href: r.ticket_id && has("tickets") ? `/tickets/${r.ticket_id}` : undefined }] : undefined}
        actions={r && edit && <>{r.status === "pending" && <Button onClick={() => setDialog("take")}>Receive</Button>}{r.status === "in_service" && <Button onClick={() => setDialog("back")}><Wrench className="h-4 w-4" /> Back from service</Button>}</>}
        figures={r ? [{ label: "Quantity", value: `${formatQty(r.qty)} ${r.uom}` }, { label: "Condition", value: CONDITION[r.condition] ?? "Not seen yet" }, { label: r.status === "pending" ? "With staff for" : "Received", value: r.status === "pending" ? (r.days ? days(r.days) : "Since today") : formatDate(r.received_at), sub: r.receiver ?? undefined, tone: r.status === "pending" && r.days > 3 ? "warn" : "default" }, { label: r.status === "exchanged" ? "Given for it" : "Half price", value: inr(r.status === "exchanged" ? r.amount : r.half_price), sub: r.vendor_name ?? "Of the buying price" }] : undefined}
        next={r?.status === "pending" && edit ? <NextStepBanner step={{ title: `Receive it from ${r.staff ?? "the customer"}`, detail: "The MAC is compared with the one that was given out.", action: null }} action={<Button size="sm" onClick={() => setDialog("take")}>Receive</Button>} /> : undefined}>
        {r && <>
          <Pipeline title="Progress" label="Return progress" steps={steps} />
          {r.mac_differs && <p className="rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-sm">Another one came back: {r.received_mac}. Expected was {r.mac}.</p>}
          {r.history.length > 0 && <DrawerSection title="Where it has been" aside={false}><UnitTrail events={r.history} /></DrawerSection>}
          <Facts title="Details" cols={2} items={[["Item of the store", r.product_name], ["MAC read off it", r.received_mac], [r.status === "in_service" ? "Service centre" : "Supplier", r.vendor_name], ["Note", r.note]]} />
        </>}
      </RecordDrawer>
      {r && dialog === "take" && <ReceiveDialog ret={r} onClose={() => setDialog(null)} onSaved={(x) => { setData((o) => ({ ...o!, ...x })); saved(); }} />}
      {r && dialog === "back" && <BackDialog ret={r} onClose={() => setDialog(null)} onSaved={(x) => { setData((o) => ({ ...o!, ...x })); saved(); }} />}
    </RecordRoute>
  );
}
