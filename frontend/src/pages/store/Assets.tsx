import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Barcode, CalendarClock, Hash, MapPin, Pencil, Plus, Router, Tag, Wrench } from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormPageLoading, FormRoute, useRouteForm } from "@/components/erp/formSurface";
import { FormSummary } from "@/components/erp/FormSections";
import { RecordRoute } from "@/components/erp/recordSurface";
import { RecordPicker } from "@/components/erp/Pickers";
import { DateInput, FieldGroup, MoneyInput, SwitchRow } from "@/components/forms";
import { Field, NativeSelect } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { formatDate, formatDateTime, inr, todayIso } from "@/lib/format";

type Every = "monthly" | "quarterly" | "half_yearly" | "yearly";
interface AssetRow {
  id: number; machine_id: string; name: string; make: string; model: string; serial_no: string | null; category: string | null; hub_id: number; hub_name: string | null; location_name: string; installed_date: string | null; warranty_expiry: string | null; expiry_date: string | null;
  buy_price: number; maintenance_required: boolean; maintenance_frequency: Every; last_maintenance_date: string | null; next_maintenance_date: string | null; status: string; notes: string | null;
}
interface Movement { id: number; direction: "out" | "in"; employee_id: number; employee_name: string | null; purpose: string | null; moved_at: string; verified_serial_no: string; serial_matched: number | boolean; notes: string | null }
interface Asset extends AssetRow { movements: Movement[] }
interface Service { id: number; maintenance_date: string | null; next_maintenance_date: string | null; notes: string | null }

const fetchAssets = listFetcher<AssetRow>("/admin/machines", { inventory_class: "asset" });
const EVERY = [{ value: "monthly", label: "Every month" }, { value: "quarterly", label: "Every 3 months" }, { value: "half_yearly", label: "Every 6 months" }, { value: "yearly", label: "Every year" }];
const STATUS = [{ value: "in_stock", label: "In the store" }, { value: "issued", label: "With staff" }, { value: "active", label: "In use" }, { value: "under_repair", label: "Under repair" }, { value: "scrapped", label: "Scrapped" }];
const word = (s: string) => STATUS.find((x) => x.value === s)?.label;
const nameOf = (a: Pick<AssetRow, "name" | "make" | "model">) => a.name || [a.make, a.model].filter(Boolean).join(" ");
const serviceDue = (a: AssetRow) => !!a.next_maintenance_date && a.next_maintenance_date <= todayIso();

/** The company's own things: OLT, splicing machine, ladder. Not sold and not given to customers. */
export default function Assets() {
  const { canEdit } = useAuth();
  const list = useServerList(fetchAssets, { defaultSort: "id", defaultDir: "desc", filterKeys: ["status", "hub_id"], byService: false });
  return (
    <Screen code="SR-10" title="Assets" description="Things the company owns and keeps, like an OLT, a splicing machine or a ladder."
      actions={<>{canEdit("machines") && <Button asChild><Link to="/inventory/assets/new"><Plus className="h-4 w-4" /> Add asset</Link></Button>}
        <ListExport list={list} spec={{ key: "assets", title: "Assets", columns: [["code", "Code", (a) => a.machine_id], ["name", "Asset", nameOf], ["make", "Make", (a) => a.make], ["model", "Model", (a) => a.model], ["serial", "Serial number", (a) => a.serial_no], ["area", "Area", (a) => a.hub_name], ["service", "Next service", (a) => formatDate(a.next_maintenance_date)], ["status", "Status", (a) => word(a.status) ?? a.status]] }} /></>}>
      <ListShell list={list} rowHref={(a) => `/machines/${a.id}`} searchPlaceholder="Name, make, model or serial number…" itemLabel="assets" empty="No assets yet" rowLabel={(a) => nameOf(a)}
        mainFilter={<NativeSelect aria-label="Status" value={list.filters.status} onChange={(v) => list.setFilter("status", v)} placeholder="All" options={STATUS} />}
        moreFilters={<Field label="Area"><RecordPicker kind="area" value={list.filters.hub_id} clearLabel="All areas" onChange={(o) => list.setFilter("hub_id", o?.value ?? "")} /></Field>}
        columns={[
          { key: "name", label: "Asset", render: (a) => <><span className="font-medium text-foreground">{nameOf(a)}</span><small className="block text-xs text-muted-foreground">{a.machine_id}</small></> },
          { key: "make", label: "Make and model", render: (a) => [a.make, a.model].filter(Boolean).join(" · ") || "—" }, { key: "serial", label: "Serial number", render: (a) => a.serial_no || "—" }, { key: "area", label: "Area", minor: true, render: (a) => a.hub_name ?? "—" },
          { key: "service", label: "Next service", render: (a) => <span className={serviceDue(a) ? "font-medium text-warning" : ""}>{formatDate(a.next_maintenance_date)}</span> }, { key: "status", label: "Status", render: (a) => <StatusBadge value={a.status} label={word(a.status)} /> },
        ]} />
    </Screen>
  );
}

const blank = () => ({ name: "", make: "", model: "", serial_no: "", hub_id: 0, location_name: "", installed_date: "", warranty_expiry: "", buy_price: "", maintenance_required: false, maintenance_frequency: "yearly" as Every, last_maintenance_date: "", status: "in_stock", notes: "" });
type Form = ReturnType<typeof blank>;

export function AssetFormPage() {
  const navigate = useNavigate();
  const { editId, form, error } = useRouteForm({ blank, load: async (id) => { const a = (await api.get<Asset>(`/admin/machines/${id}`)).data as unknown as Record<string, unknown>; return Object.fromEntries(Object.entries(blank()).map(([k, v]) => [k, typeof v === "boolean" ? !!a[k] : typeof v === "number" ? Number(a[k] ?? 0) : String(a[k] ?? "")])); } });
  if (!form) return <FormPageLoading error={error} what="the asset" />;
  const back = editId ? `/machines/${editId}` : "/inventory/assets";
  return <FormRoute backTo={back} backLabel={editId ? "Asset" : "Assets"}><AssetDialog id={editId} initial={form as Form} onClose={() => navigate(back)} onSaved={(id) => setTimeout(() => navigate(`/machines/${id}`, { replace: true }), 0)} /></FormRoute>;
}

function AssetDialog({ id, initial, onClose, onSaved }: { id: number | null; initial: Form; onClose: () => void; onSaved: (id: number) => void }) {
  const [form, setForm] = useState(initial);
  const set = (p: Partial<Form>) => setForm((f) => ({ ...f, ...p }));
  const box = (key: "name" | "make" | "model" | "serial_no" | "location_name" | "notes") => ({ value: form[key], onChange: (e: { target: { value: string } }) => set({ [key]: e.target.value }) });
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={id ? "Edit asset" : "New asset"} submitLabel="Save asset" size="lg" successMessage="Asset saved"
      summary={<FormSummary rows={[{ label: "Asset", value: form.name || "—" }, { label: "Make", value: form.make || "—" }, { label: "Model", value: form.model || "—" }, { label: "Service", value: form.maintenance_required ? EVERY.find((e) => e.value === form.maintenance_frequency)?.label : "Not needed" }]} />}
      onSubmit={async ({ idempotencyKey }) => { const body = { ...form, inventory_class: "asset" }; const r = id ? await api.put<Asset>(`/admin/machines/${id}`, body, { idempotencyKey }) : await api.post<Asset>("/admin/machines", body, { idempotencyKey }); onSaved(id ?? r.data.id); }}>
      <FieldGroup title="Asset">
        <Field label="Name" required className="sm:col-span-2"><Input autoFocus {...box("name")} placeholder="Splicing machine" /></Field>
        <Field label="Make" required><Input {...box("make")} /></Field>
        <Field label="Model" required><Input {...box("model")} /></Field>
        <Field label="Serial number" required><Input {...box("serial_no")} /></Field>
        <Field label="Status" required><NativeSelect value={form.status} onChange={(status) => set({ status })} options={STATUS.filter((s) => s.value !== "issued" || initial.status === "issued")} /></Field>
      </FieldGroup>
      <FieldGroup title="Service">
        <SwitchRow label="Needs regular service" checked={form.maintenance_required} onChange={(maintenance_required) => set({ maintenance_required })} />
        {form.maintenance_required && <><Field label="How often" required><NativeSelect value={form.maintenance_frequency} onChange={(v) => set({ maintenance_frequency: v as Every })} options={EVERY} /></Field>
          <Field label="Last service"><DateInput value={form.last_maintenance_date} onChange={(last_maintenance_date) => set({ last_maintenance_date })} max={todayIso()} /></Field></>}
      </FieldGroup>
      <FieldGroup title="More details" collapsible summary="Where it is, price, warranty">
        <Field label="Area"><RecordPicker kind="area" value={form.hub_id || ""} clearLabel={form.hub_id ? "None" : undefined} onChange={(o) => set({ hub_id: o ? Number(o.value) : 0 })} /></Field>
        <Field label="Place"><Input {...box("location_name")} placeholder="Office, first floor" /></Field>
        <Field label="In use since"><DateInput value={form.installed_date} onChange={(installed_date) => set({ installed_date })} /></Field>
        <Field label="Warranty ends"><DateInput value={form.warranty_expiry} onChange={(warranty_expiry) => set({ warranty_expiry })} /></Field>
        <Field label="Buying price"><MoneyInput value={form.buy_price} onChange={(buy_price) => set({ buy_price })} /></Field>
        <Field label="Notes" className="sm:col-span-2"><Textarea rows={2} {...box("notes")} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}

export function AssetDetailPage() {
  const id = Number(useParams().id);
  const { canEdit } = useAuth();
  const { data: a, loading, error, reload } = useRecord<Asset>("/admin/machines", id);
  const services = useFetch<Service[]>(`/admin/machines/${id}/maintenance`);
  const [dialog, setDialog] = useState<"move" | "service" | null>(null);
  const last = a?.movements[0];
  const out = last?.direction === "out";
  const done = () => { void reload(); void services.reload(); };
  return (
    <RecordRoute backTo="/inventory/assets" backLabel="Assets">
      <RecordDrawer open onOpenChange={() => undefined} loading={loading && !a} error={error} icon={Router} title={a ? nameOf(a) : "Asset"} eyebrow={a?.machine_id} badge={a && <StatusBadge value={a.status} label={word(a.status)} />}
        facts={a ? [{ icon: Tag, label: "Make and model", value: [a.make, a.model].filter(Boolean).join(" · ") }, { icon: Barcode, label: "Serial number", value: a.serial_no }, { icon: MapPin, label: "Place", value: a.location_name || a.hub_name }, { icon: CalendarClock, label: "Warranty ends", value: a.warranty_expiry ? formatDate(a.warranty_expiry) : null }] : undefined}
        actions={a && <>{canEdit("machines") && <Button variant="outline" asChild><Link to={`/inventory/assets/${id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link></Button>}{canEdit("machines") && <Button variant="outline" onClick={() => setDialog("service")}><Wrench className="h-4 w-4" /> Service done</Button>}
          {canEdit("machines") && (out || a.status === "in_stock") && <Button onClick={() => setDialog("move")}>{out ? "Take back" : "Give to staff"}</Button>}</>}
        figures={a ? [
          { label: "With", value: out ? last?.employee_name ?? "Staff" : "The office", sub: out ? `Since ${formatDate(last?.moved_at)}` : undefined }, { label: "Next service", value: a.next_maintenance_date ? formatDate(a.next_maintenance_date) : "Not needed", tone: serviceDue(a) ? "warn" : "default", icon: Wrench },
          { label: "Buying price", value: inr(a.buy_price) }, { label: "Times given out", value: a.movements.filter((m) => m.direction === "out").length, icon: Hash },
        ] : undefined}>
        {a && <>
          <DrawerSection title="Given out and taken back" aside={false}>
            <MiniTable rows={a.movements} empty="Never given out" columns={[{ label: "When", render: (m) => formatDateTime(m.moved_at) }, { label: "What", render: (m) => (m.direction === "out" ? "Given out" : "Taken back") }, { label: "Staff", render: (m) => m.employee_name ?? "—" }, { label: "For", render: (m) => m.purpose || "—" }, { label: "Serial number", render: (m) => (m.verified_serial_no ? (Number(m.serial_matched) ? "Same" : <span className="text-destructive">Different: {m.verified_serial_no}</span>) : "Not checked") }]} />
          </DrawerSection>
          <DrawerSection title="Service history" aside={false}>
            <MiniTable rows={(services.data ?? []).filter((s) => s.maintenance_date)} empty="No service yet" columns={[{ label: "Date", render: (s) => formatDate(s.maintenance_date) }, { label: "Note", render: (s) => s.notes || "—" }, { label: "Next service", render: (s) => formatDate(s.next_maintenance_date) }]} />
          </DrawerSection>
          <Facts title="Details" cols={2} items={[["Area", a.hub_name], ["In use since", formatDate(a.installed_date)], ["Service", a.maintenance_required ? EVERY.find((e) => e.value === a.maintenance_frequency)?.label : "Not needed"], ["Notes", a.notes]]} />
        </>}
      </RecordDrawer>
      {dialog === "move" && a && <MoveDialog asset={a} holder={out ? last ?? null : null} onClose={() => setDialog(null)} onSaved={done} />}
      {dialog === "service" && a && <ServiceDialog asset={a} onClose={() => setDialog(null)} onSaved={done} />}
    </RecordRoute>
  );
}

function MoveDialog({ asset, holder, onClose, onSaved }: { asset: Asset; holder: Movement | null; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ employee_id: holder?.employee_id ?? 0, purpose: "", verified_serial_no: "" });
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={holder ? `Take back from ${holder.employee_name ?? "staff"}` : "Give to staff"} submitLabel={holder ? "Take back" : "Give"} size="sm" successMessage={holder ? "Taken back" : "Given to staff"} disabled={!form.employee_id}
      onSubmit={async ({ idempotencyKey }) => { await api.post("/admin/machine-movements", { ...form, machine_id: asset.id, direction: holder ? "in" : "out", purpose: form.purpose || (holder ? "Returned" : "Work") }, { idempotencyKey }); onSaved(); }}>
      {!holder && <Field label="Staff" required><RecordPicker kind="staff" params={{ role: "technician" }} value={form.employee_id || ""} onChange={(o) => set({ employee_id: o ? Number(o.value) : 0 })} /></Field>}
      <Field label="Serial number on it" hint={`Saved as ${asset.serial_no}. Read it off the asset to be sure it is the same one.`}><Input value={form.verified_serial_no} onChange={(e) => set({ verified_serial_no: e.target.value })} /></Field>
      <Field label={holder ? "Condition" : "For"}><Input value={form.purpose} onChange={(e) => set({ purpose: e.target.value })} /></Field>
    </FormDialog>
  );
}

function ServiceDialog({ asset, onClose, onSaved }: { asset: Asset; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ maintenance_date: todayIso(), maintenance_frequency: asset.maintenance_frequency, notes: "" });
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Service done" submitLabel="Save service" size="sm" successMessage="Service saved" onSubmit={async ({ idempotencyKey }) => { await api.post(`/admin/machines/${asset.id}/maintenance`, form, { idempotencyKey }); onSaved(); }}>
      <Field label="Date" required><DateInput value={form.maintenance_date} onChange={(maintenance_date) => set({ maintenance_date })} max={todayIso()} presets={["today", "yesterday"]} /></Field>
      <Field label="How often" required><NativeSelect value={form.maintenance_frequency} onChange={(v) => set({ maintenance_frequency: v as Every })} options={EVERY} /></Field>
      <Field label="What was done"><Textarea rows={2} value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
    </FormDialog>
  );
}
