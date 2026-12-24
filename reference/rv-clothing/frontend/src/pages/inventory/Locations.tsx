import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Boxes, Building2, Eye, MapPin, Package, Pencil, Phone, Plus, Ruler, School, UserRound, Users } from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { FormSummary } from "@/components/erp/FormSections";
import { FormDialog } from "@/components/erp/FormDialog";
import { Checks, DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { LocationSelect, PartyPicker, SchoolSelect } from "@/components/erp/Pickers";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { ListExport } from "@/components/raymond/ListExport";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { CodeInput, DateInput, FieldGroup, NumberStepper, PhoneInput, SwitchRow } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { EXPORTS } from "@/lib/exportColumns";
import { formatDate, formatDateTime } from "@/lib/format";
import { qty } from "@/lib/units";
import type { CountsSummary } from "@/types/common";
import { versionOf } from "@/lib/editVersion";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { DetailTabs } from "@/components/DetailTabs";

export interface LocationRow {
  id: number; code: string; name: string; type: string; parent_id: number | null; parent_name: string | null; address: string | null; phone: string | null;
  manager_user_id: number | null; manager_name: string | null; party_id: number | null; party_name: string | null;
  daily_capacity_pcs?: number | null; working_days_per_week?: number;
  tracks_stock: boolean; pos_enabled: boolean;
  stall_start: string | null; stall_end: string | null; is_active: boolean; staff_count: number; version: number;
  /** A school's own stockroom (brief v2 I6). */
  school_id?: number | null; school_name?: string | null;
}
interface UserLite { user_id: number; name: string; role_label: string }

/** MD-04 Locations — Karur warehouse, shops, production units and temporary school stalls. */
export default function Locations() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const manage = can("masters.manage");
  const list = useServerList<LocationRow, CountsSummary>(listFetcher("/locations"), { defaultSort: "type", filterKeys: ["group", "status"], tabKeys: ["group", "status"] });
  useOpenRedirect((id) => `/inventory/locations/${id}`);

  const columns: Column<LocationRow>[] = [
    { key: "name", label: "Location", sortKey: "name", render: (r) => <div data-list-cell=""><p><strong>{r.name}</strong><small>{[r.code, r.address].filter(Boolean).join(" · ")}</small></p></div> },
    { key: "type", label: "Type", sortKey: "type", render: (r) => <StatusBadge value={r.type} /> },
    { key: "parent", minor: true, label: "Parent location", render: (r) => (r.type === "school" ? r.school_name ?? "—" : r.parent_name ?? "—") },
    { key: "manager", minor: true, label: "Manager", render: (r) => r.manager_name ?? "—" },
    { key: "stock", label: "Stock and sales", render: (r) => <>{r.tracks_stock ? "Tracks stock" : "No stock"}<small className="block text-muted-foreground">{r.pos_enabled ? "Counter enabled" : "Counter disabled"}</small></> },
    { key: "dates", minor: true, label: "Stall dates", render: (r) => (r.type === "stall" ? `${formatDate(r.stall_start)} – ${formatDate(r.stall_end)}` : "—") },
    { key: "active", label: "Active", render: (r) => <StatusBadge value={r.is_active ? "active" : "inactive"} /> },
  ];

  return (
    <Screen code="MD-04" title="Locations" description="Your warehouse, shops, stitching units and school stalls."
      actions={<>
        <ListExport spec={EXPORTS.locations} list={list} />
        {manage && <Button onClick={() => navigate("/inventory/locations/new")}><Plus className="h-4 w-4" /> Add location</Button>}
      </>}>
      <div>
        <ListTabs ariaLabel="Location status" value={list.filters.status ?? ""} onValueChange={(v) => list.setFilter("status", v)}
          tabs={[{ value: "", label: "All locations" }, { value: "active", label: "Active" }, { value: "inactive", label: "Inactive" }, { value: "expired", label: "Expired stalls" }]} />
        <ListShell list={list} columns={columns} searchPlaceholder="Search code, name or address…" rowHref={(r) => `/inventory/locations/${r.id}`} rowLabel={(r) => r.name} itemLabel="locations"
          mainFilter={<NativeSelect aria-label="Location type" value={list.filters.group} onChange={(v) => list.setFilter("group", v)} placeholder="All types"
            options={[{ value: "stores", label: "Warehouse / shops" }, { value: "stalls", label: "Stalls" }, { value: "units", label: "Job work" }, { value: "schools", label: "School stockrooms" }, { value: "samples", label: "Sample stockrooms" }, { value: "online", label: "Online channels" }]} />}
          rowActions={(r) => <>
            <DropdownMenuItem onSelect={() => navigate(`/inventory/locations/${r.id}`)}><Eye className="h-4 w-4" /> Open</DropdownMenuItem>
            {manage && <DropdownMenuItem onSelect={() => navigate(`/inventory/locations/${r.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>}
          </>} />
      </div>
    </Screen>
  );
}

export function LocationDrawer({ id, onClose, manage, canAssign, onEdit, onStaff }: { id: number | null; onClose: () => void; manage: boolean; canAssign: boolean; onEdit: (l: LocationRow) => void; onStaff: (id: number, name: string, ids: number[]) => void }) {
  const [tab, setTab] = useState("profile");
  const { data, loading, error } = useRecord<{ location: LocationRow; staff: { user_id: number; name: string; role: string }[]; stock: { metres: number; pieces: number; sets: number }; stock_by_uom: { uom: string; available: number; owned: number; in_transit: number; reserved: number; preparation: number; quarantine: number }[]; devices: { id: number; device_code: string; name: string; is_active: number; last_sync_at: string | null }[] }>("/locations", id);
  const l = data?.location;
  return (
    <RecordDrawer open={id !== null} onOpenChange={(o) => !o && onClose()} loading={loading} error={error} title={l?.name ?? "Location"} icon={MapPin} subtitle={l && <span className="font-mono">{l.code}</span>}
      badge={l && <><StatusBadge value={l.is_active ? "active" : "inactive"} /><StatusBadge value={l.type} /></>}
      eyebrow={l && "Location"}
      facts={l ? [
        ...(l.school_name ? [{ icon: School, label: "School", value: l.school_name }] : []),
        ...(l.manager_name ? [{ icon: UserRound, label: "Manager", value: l.manager_name }] : []),
        ...(l.phone ? [{ icon: Phone, label: "Phone", value: l.phone, href: `tel:${l.phone}` }] : []),
        ...(l.parent_name ? [{ icon: Building2, label: "Parent location", value: l.parent_name }] : []),
      ] : undefined}
      figures={l && data ? [
        { label: "Fabric on hand", value: l.tracks_stock ? qty(data.stock.metres, "m") : "—", sub: l.tracks_stock ? "on rolls and loose" : "no stock kept here", icon: Ruler },
        { label: "Pieces on hand", value: l.tracks_stock ? qty(data.stock.pieces, "pc") : "—", sub: l.tracks_stock ? "uniforms and other goods" : "no stock kept here", icon: Boxes },
        { label: "Kits on hand", value: l.tracks_stock ? qty(data.stock.sets, "set") : "—", sub: l.tracks_stock ? "cut kits" : "no stock kept here", icon: Package },
        { label: "Staff", value: qty(data.staff.length), sub: data.staff.length ? "work here" : "nobody assigned", icon: Users },
      ] : undefined}
      side={l && <Facts cols={2} items={[["Job-work contact", l.party_name], ["Address", l.address],
          ...(l.type === "unit" ? [["Daily capacity", l.daily_capacity_pcs ? `${qty(l.daily_capacity_pcs, "pc")}/day` : "Not set"], ["Working days / week", `${l.working_days_per_week ?? 6} days`]] as [string, string][] : []),
          ...(l.type === "stall" ? [["Stall from", formatDate(l.stall_start)], ["Stall to", formatDate(l.stall_end)]] as [string, string][] : []), ["Tracks stock", l.tracks_stock ? "Yes" : "No"], ["Counter enabled", l.pos_enabled ? "Yes" : "No"]]} />}
      actions={l && <>
        {manage && <Button size="sm" variant="outline" onClick={() => onEdit(l)}><Pencil className="h-4 w-4" /> Edit</Button>}
        {canAssign && <Button size="sm" variant="outline" onClick={() => onStaff(l.id, l.name, data.staff.map((s) => s.user_id))}><Users className="h-4 w-4" /> Assign staff</Button>}
      </>}>
      {l && data && <>
        <DetailTabs value={tab} onValueChange={setTab} tabs={[{ value: "profile", label: "Stock" }, { value: "staff", label: "Staff", count: data.staff.length }, { value: "devices", label: "POS devices", count: data.devices.length }]} />
        {tab === "profile" && <>
        {l.tracks_stock && <DrawerSection title="Stock by unit">
          <MiniTable rows={data.stock_by_uom ?? []} columns={[
            { label: "Unit", render: (r) => r.uom },
            { label: "Available", align: "right", render: (r) => qty(r.available, r.uom) },
            { label: "Reserved", align: "right", render: (r) => qty(r.reserved, r.uom) },
            { label: "In transit", align: "right", render: (r) => qty(r.in_transit, r.uom) },
            { label: "To label", align: "right", render: (r) => qty(r.preparation, r.uom) },
            { label: "Quarantine", align: "right", render: (r) => qty(r.quarantine, r.uom) },
            { label: "Owned stock", align: "right", render: (r) => qty(r.owned, r.uom) },
          ]} />
        </DrawerSection>}
        {!l.tracks_stock && <p className="text-sm text-muted-foreground">This location does not keep stock.</p>}
        </>}
        {tab === "staff" && <DrawerSection title={`Staff (${data.staff.length})`}><p className="text-sm">{data.staff.map((s) => s.name).join(", ") || "Nobody assigned — users with all-location access still work here"}</p></DrawerSection>}
        {tab === "devices" && <DrawerSection title="POS devices"><MiniTable rows={data.devices} columns={[{ label: "Device", render: (r) => `${r.name} (${r.device_code})` }, { label: "Last sync", render: (r) => formatDateTime(r.last_sync_at) }, { label: "Status", render: (r) => <StatusBadge value={r.is_active ? "active" : "inactive"} /> }]} /></DrawerSection>}
        <Checks items={["An online shop does not need its own location.", "A closed stall keeps its history.", "A transfer must go to a different location."]} />
      </>}
    </RecordDrawer>
  );
}

/** A new location, as the form starts it. */
// eslint-disable-next-line react-refresh/only-export-components
export const blankLocation = (name = ""): Record<string, any> => ({ code: "", name, type: "stall", parent_id: null, address: "", phone: "", manager_user_id: null, party_id: null, daily_capacity_pcs: "", working_days_per_week: 6, tracks_stock: true, pos_enabled: true, stall_start: "", stall_end: "", is_active: true });

/** A saved location as LocationForm edits it. */
// eslint-disable-next-line react-refresh/only-export-components
export const locationToForm = (l: LocationRow): Record<string, any> => ({
  ...l,
  stall_start: l.stall_start ?? "",
  stall_end: l.stall_end ?? "",
  address: l.address ?? "",
  phone: l.phone ?? "",
  daily_capacity_pcs: l.daily_capacity_pcs ?? "",
  working_days_per_week: l.working_days_per_week ?? 6,
});

/** MD-04 location form — the list's Add / Edit, and "+ New location" in a location picker (same fields). onDone gets the saved id. */
export function LocationForm({ form, setForm, onDone }: { form: Record<string, any>; setForm: (f: Record<string, any> | null) => void; onDone: (id?: number) => void }) {
  const { can } = useAuth();
  const { refresh } = useReference();
  const users = useFetch<UserLite[]>(can("users.manage") ? "/users" : null, { per_page: 200, status: "active" });
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  return (
    <FormDialog open onOpenChange={(o) => !o && setForm(null)} title={form.id ? `Edit ${form.name}` : "Add location"} size="lg" submitLabel={form.id ? "Save location" : "Add location"}
      summary={<FormSummary rows={[{ label: "Name", value: form.name || "—" }, { label: "Code", value: form.code || "—" }, { label: "Stock", value: form.tracks_stock ? "Tracked" : "Not tracked" }]} />}
      onSubmit={async () => {
        const body = { ...form, stall_start: form.stall_start || null, stall_end: form.stall_end || null, parent_id: form.parent_id || null, manager_user_id: form.manager_user_id || null, party_id: form.party_id || null,
          daily_capacity_pcs: form.type === "unit" && form.daily_capacity_pcs !== "" && form.daily_capacity_pcs !== null && form.daily_capacity_pcs !== undefined ? Number(form.daily_capacity_pcs) : null,
          working_days_per_week: form.type === "unit" && form.working_days_per_week !== "" && form.working_days_per_week !== null && form.working_days_per_week !== undefined ? Number(form.working_days_per_week) : 6,
          school_id: form.type === "school" || form.type === "stall" ? form.school_id || null : null };
        const r = form.id ? await api.put(`/locations/${form.id}`, body) : await api.post("/locations", body);
        onDone((r.data as { id?: number } | null)?.id ?? form.id); await refresh();
        return r;
      }}>
      <FieldGroup title="Location details" icon={MapPin} cols={2}>
        <Field label="Location code" required><CodeInput extra="-_" value={form.code} onChange={(v) => set("code", v)} placeholder="STL-SMC" /></Field>
        <Field label="Name" required className="sm:col-span-2"><Input value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="Stall — St Mary's Convent" /></Field>
        <Field label="Type" required>
          <NativeSelect value={form.type} onChange={(v) => set("type", v)} options={[{ value: "warehouse", label: "Warehouse" }, { value: "shop", label: "Shop" }, { value: "stall", label: "School stall" }, { value: "unit", label: "Production / job-work unit" }, { value: "school", label: "School stockroom" }, { value: "samples", label: "Sample stockroom" }, { value: "online", label: "Online channel (no stock)" }]} />
        </Field>
        {form.type === "stall" && <>
          <Field label="Stall start" required><DateInput value={form.stall_start} max={form.stall_end || undefined} onChange={(v) => set("stall_start", v)} presets={["today", "+7"]} /></Field>
          <Field label="Stall end" required hint="Stalls run 1 month to 45 days"><DateInput value={form.stall_end} min={form.stall_start || undefined} onChange={(v) => set("stall_end", v)} presets={["+30", "+60"]} /></Field>
        </>}
        {(form.type === "school" || form.type === "stall") && <Field label={form.type === "school" ? "Whose stockroom" : "School"} required={form.type === "school"} className="sm:col-span-2"
          hint={form.type === "school" ? "Goods can be received and labelled here; sales here take the school price" : undefined}>
          <SchoolSelect value={form.school_id ?? null} onChange={(v) => set("school_id", v)} /></Field>}
        {form.type === "unit" && <>
          <Field label="Job-work contact" className="sm:col-span-2"><PartyPicker value={form.party_id} onChange={(p) => set("party_id", p?.id ?? null)} role="job_worker" selectedLabel={form.party_name} /></Field>
          <Field label="Daily capacity (pcs)" hint="Pieces this unit finishes in a normal working day — used for delivery dates"><NumberStepper uom="pc" min={1} placeholder="Not set" value={form.daily_capacity_pcs ?? ""} onChange={(v) => set("daily_capacity_pcs", v)} /></Field>
          <Field label="Working days per week" hint="Days this unit works each week (1–7)"><NumberStepper uom="d" min={1} max={7} value={form.working_days_per_week ?? 6} onChange={(v) => set("working_days_per_week", v)} /></Field>
        </>}
      </FieldGroup>
      <FieldGroup title="More details" cols={2} collapsible summary="Contact and stock settings">
        <Field label="Parent location"><LocationSelect value={form.parent_id} onChange={(v) => set("parent_id", v)} types={["warehouse", "shop"]} placeholder="None" /></Field>
        <Field label="Phone"><PhoneInput value={form.phone} onChange={(v) => set("phone", v)} /></Field>
        <Field label="Address" className="sm:col-span-2"><Textarea rows={2} value={form.address} onChange={(e) => set("address", e.target.value)} /></Field>
        <Field label="Manager">
          <NativeSelect value={form.manager_user_id ?? ""} onChange={(v) => set("manager_user_id", v ? Number(v) : null)} placeholder="None" options={(users.data ?? []).map((u) => ({ value: u.user_id, label: `${u.name} — ${u.role_label}` }))} />
        </Field>
        <SwitchRow label="Tracks stock" checked={!!form.tracks_stock} disabled={form.type === "online"} onChange={(v) => set("tracks_stock", v)} />
        <SwitchRow label="Counter enabled" checked={!!form.pos_enabled} disabled={!["shop", "stall", "school"].includes(form.type)} onChange={(v) => set("pos_enabled", v)} />
        <SwitchRow label="Active" checked={!!form.is_active} onChange={(v) => set("is_active", v)} />
      </FieldGroup>
    </FormDialog>
  );
}

export function StaffDialog({ init, onClose, onDone }: { init: { id: number; name: string; user_ids: number[] }; onClose: () => void; onDone: () => void }) {
  const users = useFetch<UserLite[]>("/users", { per_page: 200, status: "active" });
  const [ids, setIds] = useState<number[]>(init.user_ids);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Staff at ${init.name}`} submitLabel="Assign staff"
      description="These users may see and move stock, bill and receive at this location. Changing it signs them out so the new access applies at once."
      onSubmit={async () => { const r = await api.put(`/locations/${init.id}/staff`, { user_ids: ids, version: versionOf(init) }); onDone(); return r; }}>
      <div className="max-h-80 space-y-2 overflow-y-auto">
        {(users.data ?? []).map((u) => (
          <label key={u.user_id} className="flex items-center gap-3 rounded-lg border px-3 py-2 text-sm">
            <Checkbox checked={ids.includes(u.user_id)} onCheckedChange={(v) => setIds(v ? [...ids, u.user_id] : ids.filter((x) => x !== u.user_id))} />
            <span className="flex-1">{u.name}</span><span className="text-xs text-muted-foreground">{u.role_label}</span>
          </label>
        ))}
      </div>
    </FormDialog>
  );
}
