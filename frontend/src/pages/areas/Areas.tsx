import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { MapPin, Pencil, Plus, Ticket, UsersRound } from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { DrawerSection, Facts, RecordDrawer } from "@/components/erp/RecordDrawer";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormPageLoading, FormRoute, useRouteForm } from "@/components/erp/formSurface";
import { FormSummary } from "@/components/erp/FormSections";
import { RecordRoute } from "@/components/erp/recordSurface";
import { RecordPicker } from "@/components/erp/Pickers";
import { FieldGroup, LocationInput, mapsLink, SwitchRow } from "@/components/forms";
import { Field, NativeSelect } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useRecord } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { statusLabel } from "@/lib/status";
import type { Area } from "@/types/vv";

const fetchAreas = listFetcher<Area>("/admin/hubs");

export default function Areas() {
  const { canEdit } = useAuth();
  const list = useServerList(fetchAreas, { defaultSort: "name", filterKeys: ["status"], defaultFilters: { status: "active" } });
  return (
    <Screen code="TK-04" title="Areas" description="The areas customers live in. A ticket and a collection take their area from the customer."
      actions={<>{canEdit("hubs") && <Button asChild><Link to="/areas/new"><Plus className="h-4 w-4" /> Add area</Link></Button>}
        <ListExport list={list} spec={{ key: "areas", title: "Areas", columns: [["code", "Code", (a) => a.hub_code], ["name", "Area", (a) => a.name], ["customers", "Customers", (a) => a.customers], ["tickets", "Open tickets", (a) => a.open_tickets], ["staff", "Usual staff", (a) => a.staff_name]] }} /></>}>
      <ListShell list={list} rowHref={(a) => `/areas/${a.id}`} searchPlaceholder="Area name…" itemLabel="areas" empty="No areas yet" rowLabel={(a) => a.name}
        mainFilter={<NativeSelect aria-label="Status" value={list.filters.status} onChange={(v) => list.setFilter("status", v)} options={[{ value: "active", label: "In use" }, { value: "inactive", label: "Not in use" }, { value: "all", label: "All" }]} />}
        columns={[
          { key: "name", label: "Area", sortKey: "name", render: (a) => <><span className="font-medium text-foreground">{a.name}</span><small className="block text-xs text-muted-foreground">{a.hub_code}</small></> },
          { key: "customers", label: "Customers", sortKey: "customers", align: "right", render: (a) => a.customers },
          { key: "open", label: "Open tickets", sortKey: "open_tickets", align: "right", render: (a) => a.open_tickets },
          { key: "staff", label: "Usual staff", sortKey: "staff", render: (a) => a.staff_name ?? "—" },
          { key: "map", label: "Map location", minor: true, render: (a) => (a.latitude !== null ? "Saved" : "Not saved") },
          { key: "status", label: "Status", render: (a) => <StatusBadge value={a.status} label={a.status === "active" ? "In use" : "Not in use"} /> },
        ]} />
    </Screen>
  );
}

interface AreaForm { name: string; latitude: number | null; longitude: number | null; technician_id: number | null; status: string; notes: string }
export const blankArea = (name = ""): AreaForm => ({ name, latitude: null, longitude: null, technician_id: null, status: "active", notes: "" });

/** The same boxes on the page and in the "New area" popup. */
export function AreaDialog({ id, initial, dirty, onClose, onSaved }: { id?: number | null; initial: AreaForm; dirty?: boolean; onClose: () => void; onSaved: (a: Area) => void }) {
  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<AreaForm>) => setForm((f) => ({ ...f, ...p }));
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={id ? "Edit area" : "New area"} submitLabel="Save area" size="md" onFieldErrors={setErrors}
      summary={<FormSummary rows={[{ label: "Area", value: form.name || "—" }, { label: "Map location", value: form.latitude !== null ? "Saved" : "Not saved" }]} />}
      onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = id ? await api.put<Area>(`/admin/hubs/${id}`, form, { idempotencyKey }) : await api.post<Area>("/admin/hubs", form, { idempotencyKey }); onSaved(r.data); return r; }}>
      <FieldGroup title="Area">
        <Field label="Name" required error={errors.name}><Input autoFocus value={form.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="Usual staff" error={errors.technician_id}><RecordPicker kind="staff" params={{ role: "technician" }} value={form.technician_id} clearLabel={form.technician_id ? "Nobody" : undefined} placeholder="Nobody" onChange={(o) => set({ technician_id: o ? Number(o.value) : null })} /></Field>
        <Field label="Map location" error={errors.latitude} className="sm:col-span-2"><LocationInput value={form} onChange={set} /></Field>
        <Field label="Notes" className="sm:col-span-2"><Textarea rows={2} value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
        {id ? <SwitchRow label="In use" checked={form.status === "active"} onChange={(v) => set({ status: v ? "active" : "inactive" })} /> : null}
      </FieldGroup>
    </FormDialog>
  );
}

export function AreaFormPage() {
  const navigate = useNavigate();
  const { editId, form, error } = useRouteForm({ blank: () => blankArea() as never, load: async (id) => { const a = (await api.get<Area>(`/admin/hubs/${id}`)).data; return { name: a.name, latitude: a.latitude, longitude: a.longitude, technician_id: a.technician_id, status: a.status, notes: a.notes ?? "" }; } });
  if (!form) return <FormPageLoading error={error} what="the area" />;
  const back = editId ? `/areas/${editId}` : "/areas";
  return <FormRoute backTo={back} backLabel={editId ? "Area" : "Areas"}><AreaDialog id={editId} initial={form as AreaForm} onClose={() => navigate(back)} onSaved={(a) => setTimeout(() => navigate(`/areas/${a.id}`, { replace: true }), 0)} /></FormRoute>;
}

export function AreaDetailPage() {
  const id = Number(useParams().id);
  const { canEdit } = useAuth();
  const { data: a, loading, error } = useRecord<Area>("/admin/hubs", id);
  const sum = (o?: Record<string, number>) => Object.entries(o ?? {});
  return (
    <RecordRoute backTo="/areas" backLabel="Areas">
      <RecordDrawer open onOpenChange={() => undefined} loading={loading && !a} error={error} icon={MapPin} title={a?.name ?? "Area"} eyebrow={a?.hub_code} badge={a && <StatusBadge value={a.status} label={a.status === "active" ? "In use" : "Not in use"} />}
        facts={a ? [{ icon: UsersRound, label: "Usual staff", value: a.staff_name }, { icon: MapPin, label: "Map location", value: a.latitude !== null ? "Open map" : null, href: a.latitude !== null ? mapsLink(a) : undefined }] : undefined}
        actions={a && <>{canEdit("hubs") && <Button variant="outline" asChild><Link to={`/areas/${id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link></Button>}<Button asChild><Link to={`/customers?hub_id=${id}`}><UsersRound className="h-4 w-4" /> Customers here</Link></Button></>}
        figures={a ? [
          { label: "Customers", value: a.customers, icon: UsersRound }, { label: "Active", value: (a.states?.active ?? 0) + (a.states?.ending ?? 0), icon: UsersRound },
          { label: "Expired", value: a.states?.expired ?? 0, tone: a.states?.expired ? "warn" : "default" }, { label: "Open tickets", value: a.open_tickets, icon: Ticket },
        ] : undefined}>
        {a && <>
          <DrawerSection title="Connections by service" aside={false}><Facts cols={4} items={sum(a.services).map(([k, n]) => [k, n])} /></DrawerSection>
          <DrawerSection title="Connections by status" aside={false}><Facts cols={4} items={sum(a.states).map(([k, n]) => [statusLabel(k), n])} /></DrawerSection>
          {a.notes && <DrawerSection title="Notes"><p className="whitespace-pre-wrap text-sm">{a.notes}</p></DrawerSection>}
        </>}
      </RecordDrawer>
    </RecordRoute>
  );
}
