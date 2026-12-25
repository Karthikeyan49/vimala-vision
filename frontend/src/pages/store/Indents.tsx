import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { CalendarDays, PackagePlus, Plus, Ticket, UserCog, UserRound } from "lucide-react";
import { toast } from "sonner";
import { Screen, TabbedList } from "@/components/erp/Screen";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { RecordRoute } from "@/components/erp/recordSurface";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormPage } from "@/components/erp/FormPage";
import { FormSummary } from "@/components/erp/FormSections";
import { blankItem, ItemLines, itemsBody, splitUnits, type ItemLine } from "@/components/erp/ItemLines";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { Pipeline } from "@/components/erp/Pipeline";
import { RecordPicker, type LookupOption } from "@/components/erp/Pickers";
import { DateRangeInput, FieldGroup, SegmentedControl } from "@/components/forms";
import { Field, NativeSelect } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { ListTabs } from "@/components/list/ListTabs";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useRecord } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { askReason } from "@/lib/confirm";
import { formatDate, formatDateTime, formatQty } from "@/lib/format";

interface Indent {
  id: number; indent_no: string; status: "requested" | "issued" | "cancelled"; reason: string; employee_id: number; staff: string; customer_id: number | null; customer_name: string | null; connection_id: number | null; service: string | null; user_ref: string | null; ticket_id: number | null; ticket_number: string | null;
  job_id: number | null; job_no: string | null; job_kind: string | null; note: string; cancel_reason: string; asked_by: string | null; given_by: string | null; created_at: string; issued_at: string | null; line_count: number; item_names: string;
}
interface IndentDetail extends Indent { items: { id: number; product_id: number; name: string; unit: string; serialised: boolean; kind: string; qty: number; qty_issued: number; machine_id: number | null; mac: string; make: string; on_hand: number }[] }
export const REASONS = [{ value: "general", label: "General work" }, { value: "new", label: "New connection" }, { value: "replacement", label: "Replacement" }, { value: "epon_gpon", label: "EPON to GPON" }, { value: "shifting", label: "Shifting" }];
const reasonWord = (v: string) => REASONS.find((r) => r.value === v)?.label ?? v;
const statusOf = (s: Indent["status"]) => ({ requested: { value: "requested", label: "Asked for" }, issued: { value: "issued", label: "Given out" }, cancelled: { value: "cancelled", label: "Cancelled" } })[s];
const forWhom = (i: Indent) => i.ticket_number ?? i.job_no ?? reasonWord(i.reason);
const fetchIndents = listFetcher<Indent, { counts: Record<string, number> }>("/admin/indents");

/** Items asked for and given to staff. */
export default function Indents() {
  const { canEdit } = useAuth();
  const list = useServerList(fetchIndents, { defaultSort: "number", defaultDir: "desc", filterKeys: ["status", "employee_id", "reason", "from", "to"], tabKeys: ["status"], defaultFilters: { status: "requested" }, byService: false });
  const n = (k: string) => list.summary?.counts[k] ?? 0;
  return (
    <Screen code="SR-03" title="Indents" description="Items asked for and given to staff. Giving them out takes them out of the stock, and each ONT or router is in the person's name."
      actions={<>{canEdit("indents") && <Button asChild><Link to="/indents/new"><Plus className="h-4 w-4" /> New indent</Link></Button>}
        <ListExport list={list} spec={{ key: "indents", title: "Indents", columns: [["no", "Indent", (i) => i.indent_no], ["date", "Date", (i) => formatDate(i.created_at)], ["staff", "Staff", (i) => i.staff], ["items", "Items", (i) => i.item_names], ["customer", "Customer", (i) => i.customer_name], ["for", "For", forWhom], ["status", "Status", (i) => statusOf(i.status).label]] }} /></>}>
      <TabbedList>
        <ListTabs ariaLabel="Indents" value={list.filters.status} onValueChange={(v) => list.setFilter("status", v)} tabs={[{ value: "requested", label: "Asked for", count: n("requested") }, { value: "issued", label: "Given out", count: n("issued") }, { value: "cancelled", label: "Cancelled", count: n("cancelled") }, { value: "all", label: "All", count: n("all") }]} />
        <ListShell list={list} rowHref={(i) => `/indents/${i.id}`} searchPlaceholder="Indent, item, MAC, customer or ticket…" itemLabel="indents" empty={list.filters.status === "requested" ? "Nothing is asked for" : "No indents here"} rowLabel={(i) => i.indent_no}
          mainFilter={<RecordPicker kind="staff" aria-label="Staff" value={list.filters.employee_id} clearLabel="All staff" onChange={(o) => list.setFilter("employee_id", o?.value ?? "")} />}
          moreFilters={<><Field label="For"><NativeSelect value={list.filters.reason} placeholder="All" onChange={(v) => list.setFilter("reason", v)} options={REASONS} /></Field><Field label="Dates"><DateRangeInput from={list.filters.from} to={list.filters.to} onChange={(a, b) => { list.setFilter("from", a); list.setFilter("to", b); }} /></Field></>}
          columns={[
            { key: "no", label: "Indent", sortKey: "number", render: (i) => <span className="whitespace-nowrap"><span className="font-medium text-foreground">{i.indent_no}</span><small className="block text-xs text-muted-foreground">{formatDate(i.created_at)}</small></span> },
            { key: "staff", label: "Staff", sortKey: "staff", render: (i) => i.staff }, { key: "items", label: "Items", render: (i) => i.item_names || "—" }, { key: "customer", label: "Customer", sortKey: "customer", render: (i) => i.customer_name ?? "—" },
            { key: "for", label: "For", minor: true, render: forWhom }, { key: "status", label: "Status", sortKey: "status", render: (i) => <StatusBadge {...statusOf(i.status)} /> },
          ]} />
      </TabbedList>
    </Screen>
  );
}

/** Staff, customer, items with quantity, and the MAC of each ONT or router. */
export function IndentForm() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [form, setForm] = useState({ employee_id: Number(params.get("staff")) || null as number | null, ticket_id: Number(params.get("ticket")) || null as number | null, connection_id: null as number | null, reason: "general", note: "", how: "give" });
  const [names, setNames] = useState({ staff: "", customer: "" });
  const [lines, setLines] = useState<ItemLine[]>([blankItem()]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  const give = form.how === "give";
  const chosen = lines.filter((l) => l.product_id);
  return (
    <FormPage title="New indent" icon={PackagePlus} backTo="/indents" backLabel="Indents" submitLabel={give ? "Give out" : "Save indent"} onCancel={() => navigate("/indents")} onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = await api.post<IndentDetail>("/admin/indents", { ...form, issue: give, items: itemsBody(lines) }, { idempotencyKey }); setTimeout(() => navigate(`/indents/${r.data.id}`, { replace: true }), 0); return r; }}
      summary={<FormSummary rows={[{ label: "Staff", value: names.staff || "—" }, { label: "Customer", value: names.customer || "Not for one customer" }, { label: "For", value: reasonWord(form.reason) }, { label: "Items", value: chosen.length, strong: true }]} />}>
      <FieldGroup title="Who and what for">
        <Field label="Staff" required error={errors.staff ?? errors.employee_id}><RecordPicker kind="staff" value={form.employee_id} onChange={(o) => { set({ employee_id: o ? Number(o.value) : null }); setNames((x) => ({ ...x, staff: o?.label ?? "" })); }} /></Field>
        <Field label="For" required><NativeSelect value={form.reason} onChange={(reason) => set({ reason })} options={REASONS} /></Field>
        <Field label="Ticket" hint="Its customer is taken over"><RecordPicker kind="ticket" value={form.ticket_id} clearLabel={form.ticket_id ? "No ticket" : undefined} placeholder="No ticket" onChange={(o: LookupOption | null) => { set({ ticket_id: o ? Number(o.value) : null, connection_id: null, employee_id: form.employee_id ?? o?.employee_id ?? null }); setNames((x) => ({ ...x, customer: o ? String(o.meta ?? "") : "" })); }} /></Field>
        {!form.ticket_id && <Field label="Customer"><RecordPicker kind="connection" create={false} value={form.connection_id} clearLabel={form.connection_id ? "No customer" : undefined} placeholder="Not for one customer" onChange={(o) => { set({ connection_id: o ? Number(o.value) : null }); setNames((x) => ({ ...x, customer: o?.label ?? "" })); }} /></Field>}
      </FieldGroup>
      <FieldGroup title="Items" cols={1}>
        <SegmentedControl ariaLabel="Now or later" value={form.how} onChange={(how) => { set({ how }); if (how === "give") setLines(splitUnits); }} options={[{ value: "give", label: "Give out now" }, { value: "ask", label: "Only write it down" }]} />
        <ItemLines lines={lines} onChange={setLines} units={give} />
        {errors.items && <p className="text-sm text-destructive">{errors.items}</p>}
      </FieldGroup>
      <FieldGroup title="Note" cols={1}><Field label="Note"><Textarea rows={2} value={form.note} onChange={(e) => set({ note: e.target.value })} /></Field></FieldGroup>
    </FormPage>
  );
}

export function IndentPage() {
  const id = Number(useParams().id);
  const { canEdit, modules } = useAuth();
  const { data: i, loading, error, setData } = useRecord<IndentDetail>("/admin/indents", id);
  const [give, setGive] = useState(false);
  const edit = canEdit("indents"); const has = (m: string) => !modules || modules.includes(m);
  const cancel = async () => { const reason = await askReason({ title: "Cancel this indent?", submit: "Cancel indent", destructive: true }); if (!reason) return; try { const r = await api.post<IndentDetail>(`/admin/indents/${id}/cancel`, { reason }); setData(r.data); toast.success(r.message); } catch (e) { toast.error(errorMessage(e)); } };
  const short = i?.status === "requested" ? i.items.filter((x) => x.qty > x.on_hand) : [];
  return (
    <RecordRoute backTo="/indents" backLabel="Indents">
      <RecordDrawer open onOpenChange={() => undefined} loading={loading && !i} error={error} icon={PackagePlus} title={i?.indent_no ?? "Indent"} eyebrow={i && reasonWord(i.reason)} badge={i && <StatusBadge {...statusOf(i.status)} />}
        facts={i ? [{ icon: UserCog, label: "Staff", value: i.staff }, { icon: UserRound, label: i.service ? `${i.service} ${i.user_ref ?? ""}` : "Customer", value: i.customer_name ?? "Not for one customer", href: i.customer_id && has("customers") ? `/customers/${i.customer_id}` : undefined }, { icon: Ticket, label: "Ticket or job", value: i.ticket_number ?? i.job_no ?? null, href: i.ticket_id && has("tickets") ? `/tickets/${i.ticket_id}` : i.job_id && has(i.job_kind === "shifting" ? "shifting" : "new_connections") ? `/${i.job_kind === "shifting" ? "shifting" : "new-connections"}/${i.job_id}` : undefined }, { icon: CalendarDays, label: "Asked on", value: formatDate(i.created_at) }] : undefined}
        actions={i && edit && i.status === "requested" && <><Button variant="outline" onClick={() => void cancel()}>Cancel indent</Button><Button onClick={() => setGive(true)}>Give out</Button></>}
        figures={i ? [{ label: "Items", value: i.items.length }, { label: "ONTs and routers", value: i.items.filter((x) => x.serialised).reduce((n, x) => n + x.qty, 0), sub: "Each by its MAC" }, { label: "Asked by", value: i.asked_by ?? "—", sub: formatDateTime(i.created_at) }, { label: "Given by", value: i.given_by ?? "Not yet", sub: i.issued_at ? formatDateTime(i.issued_at) : undefined }] : undefined}
        next={i?.status === "requested" && edit ? <NextStepBanner step={{ title: short.length ? `Not enough ${short.map((s) => s.name).join(", ")}` : `Give the items to ${i.staff}`, detail: short.length ? "Change the quantity when giving out, or receive goods first." : "The stock goes down now.", action: null }} action={<Button size="sm" onClick={() => setGive(true)}>Give out</Button>} /> : undefined}>
        {i && <>
          {i.status === "cancelled" && <p className="rounded-lg border bg-muted px-4 py-3 text-sm">Cancelled: {i.cancel_reason}</p>}
          <Pipeline title="Progress" label="Indent progress" steps={[{ key: "a", title: "Asked for", state: "done", detail: formatDateTime(i.created_at) }, { key: "g", title: "Given out", state: i.status === "issued" ? "done" : i.status === "cancelled" ? "stopped" : "current", detail: i.issued_at ? formatDateTime(i.issued_at) : undefined }]} />
          <DrawerSection title="Items" aside={false}><MiniTable rows={i.items} columns={[{ label: "Item", render: (x) => <>{x.name}{x.mac && <small className="block text-xs text-muted-foreground">{[x.make, x.mac].filter(Boolean).join(" ")}</small>}</> }, { label: "Quantity", align: "right", render: (x) => `${formatQty(x.qty)} ${x.unit}` }, ...(i.status === "requested" ? [{ label: "In the store", align: "right" as const, render: (x: IndentDetail["items"][number]) => <span className={x.qty > x.on_hand ? "font-medium text-destructive" : ""}>{formatQty(x.on_hand)} {x.unit}</span> }] : [])]} /></DrawerSection>
          <Facts title="Details" cols={2} items={[["For", reasonWord(i.reason)], ["Note", i.note]]} />
        </>}
      </RecordDrawer>
      {give && i && <GiveDialog indent={i} onClose={() => setGive(false)} onSaved={setData} />}
    </RecordRoute>
  );
}

function GiveDialog({ indent, onClose, onSaved }: { indent: IndentDetail; onClose: () => void; onSaved: (i: IndentDetail) => void }) {
  const [lines, setLines] = useState<ItemLine[]>([]);
  useEffect(() => setLines(splitUnits(indent.items.map((x) => ({ product_id: x.product_id, name: x.name, unit: x.unit, serialised: x.serialised, qty: String(x.qty), machine_id: x.machine_id, mac: x.mac })))), [indent]);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Give out ${indent.indent_no}`} description={`To ${indent.staff}. Choose the MAC of each ONT and router.`} submitLabel="Give out" size="xl" onSubmit={async ({ idempotencyKey }) => { const r = await api.post<IndentDetail>(`/admin/indents/${indent.id}/issue`, { items: itemsBody(lines) }, { idempotencyKey }); onSaved(r.data); return r; }}>
      <ItemLines lines={lines} onChange={setLines} units />
    </FormDialog>
  );
}
