import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Briefcase, IndianRupee, Mail, MapPin, Package, Pencil, Phone, Plus, Ticket, UserCog, X } from "lucide-react";
import { toast } from "sonner";
import { EntityDocumentsPanel } from "@/components/EntityDocumentsPanel";
import { Screen } from "@/components/erp/Screen";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormPageLoading, FormRoute, useRouteForm } from "@/components/erp/formSurface";
import { FormSummary } from "@/components/erp/FormSections";
import { RecordRoute } from "@/components/erp/recordSurface";
import { RecordPicker, type LookupOption } from "@/components/erp/Pickers";
import { CodeInput, DateInput, FieldGroup, PhoneInput } from "@/components/forms";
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
import { errorMessage } from "@/lib/api/errors";
import { confirmAction } from "@/lib/confirm";
import { formatDate, formatQty, inr } from "@/lib/format";

interface EmployeeRow {
  id: number; user_id: number | null; name: string; phone: string; email: string; staff_role: string; role_label: string; login: "none" | "on" | "off"; designation: string; hub_id: number | null; hub_name: string | null;
  status: "active" | "inactive"; date_of_joining: string | null; date_of_birth: string | null; open_tickets: number; notes: string; address: string; blood_group: string; pan_no: string; aadhaar_no: string; epf_no: string;
  bank_account_no: string; bank_ifsc: string; bank_name: string; bank_account_name: string;
}
interface Employee extends EmployeeRow {
  areas: { id: number; name: string }[]; hub_ids: number[]; cash: number;
  tickets: { id: number; ticket_number: string; kind: string; title: string; status: string; temp_fix: boolean; created_at: string; customer_name: string | null }[];
  units: { id: number; name: string; make: string; mac: string; product_id: number | null }[]; held: { id: number; name: string; unit: string; qty: string }[];
  assets: { id: number; code: string; name: string; make: string; model: string; serial_no: string }[];
}
interface Role { value: string; label: string; custom: boolean; in_use: number }

const fetchEmployees = listFetcher<EmployeeRow>("/admin/employees");
const LOGIN = { on: { value: "active", label: "Login on" }, off: { value: "inactive", label: "Login off" }, none: { value: "draft", label: "No login" } };
export const useRoles = () => (useFetch<Role[]>("/admin/staff-roles").data ?? []).map((r) => ({ value: r.value, label: r.label }));

export default function Employees() {
  const { canEdit } = useAuth();
  const roles = useRoles();
  const list = useServerList(fetchEmployees, { defaultSort: "name", filterKeys: ["staff_role", "hub_id", "status"], defaultFilters: { status: "active" }, byService: false });
  return (
    <Screen code="ST-01" title="Employees" description="Everybody who works here. A login and what it may open are set under Settings, Users and roles."
      actions={<>{canEdit("employees") && <Button asChild><Link to="/employees/new"><Plus className="h-4 w-4" /> Add employee</Link></Button>}
        <ListExport list={list} spec={{ key: "employees", title: "Employees", columns: [["name", "Name", (e) => e.name], ["role", "Role", (e) => e.role_label], ["phone", "Mobile", (e) => e.phone], ["area", "Area", (e) => e.hub_name], ["joined", "Joined on", (e) => formatDate(e.date_of_joining)], ["open", "Open tickets", (e) => e.open_tickets]] }} /></>}>
      <ListShell list={list} rowHref={(e) => `/employees/${e.id}`} searchPlaceholder="Name, mobile or job title…" itemLabel="employees" empty="Nobody here" rowLabel={(e) => e.name}
        mainFilter={<NativeSelect aria-label="Role" value={list.filters.staff_role} onChange={(v) => list.setFilter("staff_role", v)} placeholder="All roles" options={roles} />}
        moreFilters={<>
          <Field label="Area"><RecordPicker kind="area" value={list.filters.hub_id} clearLabel="All areas" onChange={(o) => list.setFilter("hub_id", o?.value ?? "")} /></Field>
          <Field label="Status"><NativeSelect value={list.filters.status} onChange={(v) => list.setFilter("status", v)} options={[{ value: "active", label: "Working here" }, { value: "inactive", label: "Left" }, { value: "all", label: "All" }]} /></Field>
        </>}
        columns={[
          { key: "name", label: "Name", sortKey: "name", render: (e) => <><span className="font-medium text-foreground">{e.name}</span>{e.designation && <small className="block text-xs text-muted-foreground">{e.designation}</small>}</> },
          { key: "role", label: "Role", sortKey: "role", render: (e) => e.role_label }, { key: "phone", label: "Mobile", render: (e) => e.phone }, { key: "area", label: "Area", minor: true, render: (e) => e.hub_name ?? "—" },
          { key: "open", label: "Open tickets", sortKey: "open", align: "right", render: (e) => e.open_tickets }, { key: "joined", label: "Joined on", sortKey: "joined", minor: true, render: (e) => formatDate(e.date_of_joining) },
          { key: "login", label: "Login", render: (e) => (e.status === "active" ? <StatusBadge {...LOGIN[e.login]} /> : <StatusBadge value="inactive" label="Left" />) },
        ]} />
    </Screen>
  );
}

const TEXTS = ["name", "phone", "email", "staff_role", "designation", "notes", "address", "blood_group", "pan_no", "aadhaar_no", "epf_no", "bank_account_no", "bank_ifsc", "bank_name", "bank_account_name"] as const;
type Form = Record<(typeof TEXTS)[number], string> & { date_of_joining: string; date_of_birth: string; hub_ids: number[]; areas: { id: number; name: string }[] };
const blank = (): Form => ({ ...(Object.fromEntries(TEXTS.map((k) => [k, ""])) as Record<(typeof TEXTS)[number], string>), staff_role: "field_technician", date_of_joining: "", date_of_birth: "", hub_ids: [], areas: [] });

export function EmployeeFormPage() {
  const navigate = useNavigate();
  const { editId, form, error } = useRouteForm({
    blank: () => blank(),
    load: async (id) => { const e = (await api.get<Employee>(`/admin/employees/${id}`)).data; return { ...Object.fromEntries(TEXTS.map((k) => [k, e[k] ?? ""])), date_of_joining: e.date_of_joining ?? "", date_of_birth: e.date_of_birth ?? "", hub_ids: e.hub_ids, areas: e.areas }; },
  });
  if (!form) return <FormPageLoading error={error} what="the employee" />;
  const back = editId ? `/employees/${editId}` : "/employees";
  return <FormRoute backTo={back} backLabel={editId ? "Employee" : "Employees"}><EmployeeDialog id={editId} initial={form as Form} onClose={() => navigate(back)} onSaved={(e) => setTimeout(() => navigate(`/employees/${e.id}`, { replace: true }), 0)} /></FormRoute>;
}

function EmployeeDialog({ id, initial, onClose, onSaved }: { id: number | null; initial: Form; onClose: () => void; onSaved: (e: Employee) => void }) {
  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const roles = useRoles();
  const set = (p: Partial<Form>) => setForm((f) => ({ ...f, ...p }));
  const box = (key: (typeof TEXTS)[number]) => ({ value: form[key], onChange: (e: { target: { value: string } }) => set({ [key]: e.target.value }) });
  const areas = (a: Form["areas"]) => set({ areas: a, hub_ids: a.map((x) => x.id) });
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={id ? "Edit employee" : "New employee"} submitLabel="Save employee" size="lg" onFieldErrors={setErrors}
      summary={<FormSummary rows={[{ label: "Name", value: form.name || "—" }, { label: "Role", value: roles.find((r) => r.value === form.staff_role)?.label ?? "—" }, { label: "Mobile", value: form.phone || "—" }, { label: "Areas", value: form.areas.map((a) => a.name).join(", ") || "None" }]}>
        {!id && <p className="mt-3 text-xs text-muted-foreground">To let this person sign in, add a login under Users and roles after saving.</p>}
      </FormSummary>}
      onSubmit={async ({ idempotencyKey }) => { setErrors({}); const body = { ...form, areas: undefined }; const r = id ? await api.put<Employee>(`/admin/employees/${id}`, body, { idempotencyKey }) : await api.post<Employee>("/admin/employees", body, { idempotencyKey }); onSaved(r.data); return r; }}>
      <FieldGroup title="Employee">
        <Field label="Name" required error={errors.name}><Input autoFocus {...box("name")} /></Field>
        <Field label="Mobile" required error={errors.phone} hint={id ? "A login with this number changes with it" : "Staff sign in with this number"}><PhoneInput value={form.phone} onChange={(phone) => set({ phone })} /></Field>
        <Field label="Role" required error={errors.staff_role}><NativeSelect value={form.staff_role} onChange={(staff_role) => set({ staff_role })} options={roles} /></Field>
        <Field label="Job title"><Input {...box("designation")} /></Field>
      </FieldGroup>
      <FieldGroup title="Areas" hint="Where this person usually works. Any ticket can still be given to anybody.">
        <Field label="Add an area" error={errors.hub_ids} className="sm:col-span-2">
          <RecordPicker kind="area" value="" placeholder="Choose an area…" onChange={(o: LookupOption | null) => o && !form.hub_ids.includes(Number(o.value)) && areas([...form.areas, { id: Number(o.value), name: String(o.label) }])} />
        </Field>
        {form.areas.length > 0 && <ul className="flex flex-wrap gap-2 sm:col-span-2">{form.areas.map((a, i) => (
          <li key={a.id} className="inline-flex items-center gap-1 rounded-full border bg-muted/40 py-1 pl-3 pr-1 text-sm">{a.name}{i === 0 && form.areas.length > 1 && <span className="text-xs text-muted-foreground">main</span>}
            <button type="button" aria-label={`Remove ${a.name}`} onClick={() => areas(form.areas.filter((x) => x.id !== a.id))} className="grid h-7 w-7 cursor-pointer place-items-center rounded-full hover:bg-muted"><X className="h-3.5 w-3.5" /></button></li>))}</ul>}
      </FieldGroup>
      <FieldGroup title="More details" collapsible summary="Joined on, address, email, identity and bank">
        <Field label="Joined on"><DateInput value={form.date_of_joining} onChange={(date_of_joining) => set({ date_of_joining })} /></Field>
        <Field label="Date of birth"><DateInput value={form.date_of_birth} onChange={(date_of_birth) => set({ date_of_birth })} /></Field>
        <Field label="Address" className="sm:col-span-2"><Textarea rows={2} {...box("address")} /></Field>
        <Field label="Email" error={errors.email}><Input type="email" {...box("email")} /></Field>
        <Field label="Blood group"><Input {...box("blood_group")} maxLength={20} /></Field>
        <Field label="Aadhaar number"><CodeInput value={form.aadhaar_no} onChange={(aadhaar_no) => set({ aadhaar_no })} length={12} digitsOnly /></Field>
        <Field label="PAN"><CodeInput value={form.pan_no} onChange={(pan_no) => set({ pan_no })} length={10} /></Field>
        <Field label="Bank account number"><Input {...box("bank_account_no")} maxLength={18} inputMode="numeric" /></Field>
        <Field label="IFSC"><CodeInput value={form.bank_ifsc} onChange={(bank_ifsc) => set({ bank_ifsc })} length={11} /></Field>
        <Field label="Bank"><Input {...box("bank_name")} /></Field>
        <Field label="Name on the account"><Input {...box("bank_account_name")} /></Field>
        <Field label="Notes" className="sm:col-span-2"><Textarea rows={2} {...box("notes")} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}

const hide = (v: string) => (v.length > 4 ? `${"•".repeat(v.length - 4)}${v.slice(-4)}` : v);

export function EmployeeDetailPage() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const { canEdit } = useAuth();
  const { data: e, loading, error, setData, reload } = useRecord<Employee>("/admin/employees", id);
  const edit = canEdit("employees");
  const leave = async () => {
    if (!e) return;
    const back = e.status !== "active";
    if (!(await confirmAction(back ? { title: `${e.name} works here again?`, confirmLabel: "Yes, bring back" } : { title: `${e.name} has left?`, body: "They go out of the lists and their login is switched off. Their history stays.", confirmLabel: "Mark as left", destructive: true }))) return;
    try { const r = await api.post<Employee>(`/admin/employees/${id}/${back ? "back" : "leave"}`); setData(r.data); void reload(); toast.success(r.message); } catch (x) { toast.error(errorMessage(x)); }
  };
  const items = (e?.units?.length ?? 0) + (e?.held?.length ?? 0) + (e?.assets?.length ?? 0);
  return (
    <RecordRoute backTo="/employees" backLabel="Employees">
      <RecordDrawer open onOpenChange={() => undefined} loading={loading && !e} error={error} icon={UserCog} title={e?.name ?? "Employee"} eyebrow={e?.role_label} badge={e && (e.status === "active" ? <StatusBadge {...LOGIN[e.login]} /> : <StatusBadge value="inactive" label="Left" />)} subtitle={e?.designation}
        facts={e ? [{ icon: Phone, label: "Mobile", value: e.phone, href: `tel:${e.phone}` }, { icon: Mail, label: "Email", value: e.email }, { icon: MapPin, label: "Areas", value: e.areas.map((a) => a.name).join(", ") }, { icon: Briefcase, label: "Joined on", value: e.date_of_joining ? formatDate(e.date_of_joining) : null }] : undefined}
        actions={e && edit && <><Button variant="outline" onClick={() => void leave()}>{e.status === "active" ? "Has left" : "Works here again"}</Button><Button asChild><Link to={`/employees/${id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link></Button></>}
        figures={e?.tickets ? [
          { label: "Open tickets", value: e.open_tickets, icon: Ticket, sub: "Given to them now" }, { label: "Cash with them", value: inr(e.cash), icon: IndianRupee, tone: e.cash > 0 ? "warn" : "default", sub: "Not handed over yet" },
          { label: "Items with them", value: items, icon: Package, sub: "ONTs, routers, stock and tools" }, { label: "Role", value: e.role_label, icon: UserCog, sub: e.login === "none" ? "Cannot sign in yet" : e.login === "on" ? "Can sign in" : "Login switched off" },
        ] : undefined}>
        {e?.tickets && <>
          <DrawerSection title="Latest tickets" aside={false}>
            <MiniTable rows={e.tickets} empty="No tickets yet" onRowClick={canEdit("tickets") ? (t) => navigate(`/tickets/${t.id}`) : undefined} columns={[
              { label: "Ticket", render: (t) => <span className="whitespace-nowrap">{t.ticket_number}<small className="block text-xs text-muted-foreground">{formatDate(t.created_at)}</small></span> }, { label: "Work", render: (t) => t.title }, { label: "Customer", render: (t) => t.customer_name ?? "—" }, { label: "Status", render: (t) => <StatusBadge value={t.status} /> },
            ]} />
          </DrawerSection>
          <DrawerSection title="Items with them" aside={false}>
            <MiniTable empty="Nothing with them" rows={[...e.units.map((u) => ({ key: `u${u.id}`, name: u.name, what: [u.make, u.mac].filter(Boolean).join(" · "), qty: "1" })), ...e.held.map((h) => ({ key: `h${h.id}`, name: h.name, what: "Stock", qty: `${formatQty(Number(h.qty))} ${h.unit}` })), ...e.assets.map((a) => ({ key: `a${a.id}`, name: a.name || a.model, what: `Asset · ${[a.make, a.serial_no].filter(Boolean).join(" · ")}`, qty: "1" }))]}
              columns={[{ label: "Item", render: (r) => r.name }, { label: "Details", render: (r) => r.what }, { label: "Quantity", align: "right", render: (r) => r.qty }]} />
          </DrawerSection>
          <Facts title="Details" cols={2} items={[["Address", e.address], ["Date of birth", e.date_of_birth ? formatDate(e.date_of_birth) : ""], ["Blood group", e.blood_group], ["Aadhaar number", hide(e.aadhaar_no)], ["PAN", hide(e.pan_no)], ["Bank account", hide(e.bank_account_no)], ["IFSC", e.bank_ifsc], ["Bank", e.bank_name], ["Notes", e.notes]]} />
          <DrawerSection title="Papers"><EntityDocumentsPanel entity="employees" id={id} /></DrawerSection>
        </>}
      </RecordDrawer>
    </RecordRoute>
  );
}
