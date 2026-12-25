import { useMemo, useState } from "react";
import { KeyRound, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Screen, TabbedList } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { MiniTable } from "@/components/erp/RecordDrawer";
import { FieldGroup, PhoneInput, SegmentedControl, SwitchRow } from "@/components/forms";
import { Field, NativeSelect } from "@/components/list/Field";
import { ListTabs } from "@/components/list/ListTabs";
import { SearchInput } from "@/components/SearchInput";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { confirmAction } from "@/lib/confirm";

type Level = "hidden" | "view" | "edit";
type Levels = Record<string, Level>;
interface Module { key: string; label: string; section: string; needs: string | null; needs_label: string | null }
interface Role { value: string; label: string; configurable: boolean; phone_only: boolean; full_access?: boolean }
interface Staff { user_id: number; employee_id: number; name: string; phone: string; email: string | null; staff_role: string; role_label: string; is_active: boolean; permissions: Levels; custom: boolean; phone_only: boolean; full_access: boolean; login_id: string }
interface Access { staff: Staff[]; modules: Module[]; roles: Role[] }
interface Matrix { modules: Module[]; roles: Role[]; levels: Record<string, Levels> }

const LEVELS = [{ value: "hidden", label: "No" }, { value: "view", label: "Look" }, { value: "edit", label: "Change" }] as const;

export default function Users() {
  const { data, error, reload } = useFetch<Access>("/admin/staff-access");
  const { canEdit } = useAuth();
  const [tab, setTab] = useState("logins");
  const [search, setSearch] = useState("");
  const [dialog, setDialog] = useState<Staff | "new" | null>(null);
  const [password, setPassword] = useState<Staff | null>(null);
  const edit = canEdit("user_management");
  const rows = useMemo(() => { const q = search.trim().toLowerCase(); return (data?.staff ?? []).filter((s) => !q || [s.name, s.login_id, s.role_label].some((v) => v.toLowerCase().includes(q))); }, [data, search]);
  const remove = async (s: Staff) => {
    if (!(await confirmAction({ title: `Remove the login of ${s.name}?`, body: "They cannot sign in any more. Their employee record and history stay.", confirmLabel: "Remove login", destructive: true }))) return;
    try { const r = await api.delete(`/admin/staff-access/${s.user_id}`); toast.success(r.message); void reload(); } catch (e) { toast.error(errorMessage(e)); }
  };
  return (
    <Screen code="SE-02" title="Users and roles" description="Who can sign in, and what each role may open. The owner opens everything."
      actions={edit && tab === "logins" && <Button onClick={() => setDialog("new")}><Plus className="h-4 w-4" /> Add login</Button>}>
      <TabbedList>
        <ListTabs ariaLabel="Users and roles" value={tab} onValueChange={setTab} tabs={[{ value: "logins", label: "Logins", count: data?.staff.length }, { value: "roles", label: "Roles" }]} />
        {error && <p className="p-4 text-sm text-destructive">{error}</p>}
        {tab === "roles" ? <Roles edit={edit} /> : (
          <div className="rounded-b-xl border bg-card">
            <div className="border-b p-2.5"><SearchInput containerClassName="w-full" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, login or role…" /></div>
            <MiniTable rows={rows.map((s) => ({ ...s, id: s.user_id }))} empty={data ? "No logins yet" : "Loading…"} columns={[
              { label: "Name", render: (s) => <span className="font-medium text-foreground">{s.name}</span> }, { label: "Signs in with", render: (s) => s.login_id }, { label: "Role", render: (s) => <>{s.role_label}{s.custom && <small className="block text-xs text-muted-foreground">Own rights</small>}</> },
              { label: "Status", render: (s) => <StatusBadge value={s.is_active ? "active" : "inactive"} label={s.is_active ? "Can sign in" : "Switched off"} /> },
              ...(edit ? [{ label: "Actions", align: "right" as const, render: (s: Staff) => (
                <span className="inline-flex gap-1">
                  <Button size="icon" variant="ghost" aria-label={`New password for ${s.name}`} title="New password" onClick={() => setPassword(s)}><KeyRound className="h-4 w-4" /></Button>
                  <Button size="icon" variant="ghost" aria-label={`Edit the login of ${s.name}`} title="Edit" onClick={() => setDialog(s)}><Pencil className="h-4 w-4" /></Button>
                  <Button size="icon" variant="ghost" aria-label={`Remove the login of ${s.name}`} title="Remove login" onClick={() => void remove(s)}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                </span>) }] : []),
            ]} />
          </div>
        )}
      </TabbedList>
      {dialog && data && <LoginDialog staff={dialog === "new" ? null : dialog} access={data} onClose={() => setDialog(null)} onSaved={() => void reload()} />}
      {password && <PasswordDialog staff={password} onClose={() => setPassword(null)} />}
    </Screen>
  );
}

function LoginDialog({ staff, access, onClose, onSaved }: { staff: Staff | null; access: Access; onClose: () => void; onSaved: () => void }) {
  const people = useFetch<{ id: number; name: string; phone: string; staff_role: string; user_id: number | null }[]>(staff ? null : "/admin/employees", { status: "active", limit: 200 }).data?.filter((e) => !e.user_id) ?? [];
  const [form, setForm] = useState({ employee_id: "", staff_role: staff?.staff_role ?? "field_technician", phone: staff?.phone ?? "", email: staff?.email ?? "", password: "", is_active: staff?.is_active ?? true });
  const [own, setOwn] = useState(staff?.custom ?? false);
  const [levels, setLevels] = useState<Levels>(staff?.permissions ?? {});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  const role = access.roles.find((r) => r.value === form.staff_role);
  const picks = !!staff && !!role?.configurable && !role.phone_only;
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={staff ? `Login of ${staff.name}` : "New login"} submitLabel="Save login" size={picks && own ? "xl" : "md"} onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => {
        setErrors({});
        const { employee_id, password, ...rest } = form;
        const r = staff ? await api.put(`/admin/staff-access/${staff.user_id}`, { ...rest, ...(picks ? { permissions: own ? levels : {} } : {}) }, { idempotencyKey }) : await api.post("/admin/staff-access", { ...rest, employee_id: Number(employee_id), password }, { idempotencyKey });
        onSaved(); return r;
      }}>
      <FieldGroup>
        {!staff && <Field label="Employee" required className="sm:col-span-2" hint="Only people with no login yet">
          <NativeSelect value={form.employee_id} onChange={(employee_id) => { const e = people.find((p) => String(p.id) === employee_id); set({ employee_id, phone: e?.phone ?? "", staff_role: e?.staff_role ?? form.staff_role }); }} placeholder="Choose…" options={people.map((p) => ({ value: p.id, label: p.name }))} /></Field>}
        <Field label="Role" required className="sm:col-span-2" hint={role?.full_access ? "Opens everything, including money and logins" : role?.phone_only ? "Uses the phone app only" : undefined}><NativeSelect value={form.staff_role} onChange={(staff_role) => set({ staff_role })} options={access.roles.map((r) => ({ value: r.value, label: r.label }))} /></Field>
        <Field label="Mobile" required hint="They sign in with this number"><PhoneInput value={form.phone} onChange={(phone) => set({ phone })} /></Field>
        <Field label="Email" hint="Can also be used to sign in"><Input type="email" value={form.email} onChange={(e) => set({ email: e.target.value })} /></Field>
        {!staff && <Field label="Password" required error={errors.password} hint="At least 8 letters or numbers" className="sm:col-span-2"><Input type="password" autoComplete="new-password" value={form.password} onChange={(e) => set({ password: e.target.value })} /></Field>}
        {staff && <SwitchRow label="Can sign in" checked={form.is_active} onChange={(is_active) => set({ is_active })} />}
        {picks && <SwitchRow label="Own rights" hint="Off: the same as everybody with this role" checked={own} onChange={setOwn} />}
      </FieldGroup>
      {picks && own && <LevelTable modules={access.modules} levels={levels} onChange={setLevels} />}
    </FormDialog>
  );
}

function PasswordDialog({ staff, onClose }: { staff: Staff; onClose: () => void }) {
  const [password, setPassword] = useState("");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`New password for ${staff.name}`} description="They are signed out everywhere and sign in with the new password." submitLabel="Save password" size="sm" successMessage="Password changed"
      onSubmit={async ({ idempotencyKey }) => { await api.put(`/admin/staff-access/${staff.user_id}`, { password }, { idempotencyKey }); }}>
      <Field label="New password" required hint="At least 8 letters or numbers"><Input autoFocus type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
    </FormDialog>
  );
}

/** One line for each page: no, look, or change. */
function LevelTable({ modules, levels, onChange, disabled }: { modules: Module[]; levels: Levels; onChange: (l: Levels) => void; disabled?: boolean }) {
  const groups = modules.filter((m) => m.key !== "tech_app").reduce<Record<string, Module[]>>((all, m) => { (all[m.section] ??= []).push(m); return all; }, {});
  return (
    <div className="grid gap-x-8 gap-y-5 lg:grid-cols-2">
      {Object.entries(groups).map(([section, list]) => (
        <section key={section}>
          <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{section}</h3>
          <ul className="divide-y rounded-lg border">
            {list.map((m) => (
              <li key={m.key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-sm">
                <span>{m.label}{m.needs_label && <small className="block text-xs text-muted-foreground">Needs {m.needs_label}</small>}</span>
                <SegmentedControl size="sm" ariaLabel={m.label} value={levels[m.key] ?? "hidden"} onChange={(v) => !disabled && onChange({ ...levels, [m.key]: v })} options={[...LEVELS]} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Roles({ edit }: { edit: boolean }) {
  const { data, error, reload } = useFetch<Matrix>("/admin/staff-access/roles");
  const roles = useFetch<{ value: string; label: string; custom: boolean; in_use: number }[]>("/admin/staff-roles");
  const [role, setRole] = useState("office");
  const [changed, setChanged] = useState<Levels | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  if (!data) return <p className="rounded-b-xl border bg-card p-6 text-sm text-muted-foreground">{error ?? "Loading…"}</p>;
  const at = data.roles.find((r) => r.value === role) ?? data.roles[0];
  const info = roles.data?.find((r) => r.value === at.value);
  const levels = changed ?? data.levels[at.value] ?? {};
  const pick = async (v: string) => { if (!changed || (await confirmAction({ title: "Leave without saving?", body: `The changes to ${at.label} are not saved.`, confirmLabel: "Leave", destructive: true }))) { setChanged(null); setRole(v); } };
  const save = async () => { setBusy(true); try { const r = await api.put(`/admin/staff-access/roles/${at.value}`, { permissions: levels }); await reload(); setChanged(null); toast.success(r.message); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); } };
  const remove = async () => {
    if (!(await confirmAction({ title: `Remove the role ${at.label}?`, confirmLabel: "Remove role", destructive: true }))) return;
    try { await api.delete(`/admin/staff-roles/${at.value}`); setRole("office"); setChanged(null); await reload(); await roles.reload(); toast.success("Role removed"); } catch (e) { toast.error(errorMessage(e)); }
  };
  return (
    <div className="rounded-b-xl border bg-card p-4 sm:p-5">
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <NativeSelect aria-label="Role" className="w-full sm:w-56" value={at.value} onChange={(v) => void pick(v)} options={data.roles.map((r) => ({ value: r.value, label: r.label }))} />
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">{at.phone_only ? "Phone app only: own jobs, collections, materials and attendance." : info ? `${info.in_use} ${info.in_use === 1 ? "person has" : "people have"} this role` : ""}</p>
        {edit && <>{info?.custom && <Button variant="outline" onClick={() => void remove()}>Remove role</Button>}<Button variant="outline" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Add role</Button></>}
      </div>
      {!at.phone_only && <>
        <LevelTable modules={data.modules} levels={levels} onChange={setChanged} disabled={!edit} />
        {edit && <div className="mt-5 flex gap-2 border-t pt-4"><Button variant="outline" disabled={!changed || busy} onClick={() => setChanged(null)}>Undo changes</Button><Button disabled={!changed || busy} onClick={() => void save()}>Save rights</Button></div>}
      </>}
      {adding && <AddRole onClose={() => setAdding(false)} onSaved={(v) => { void reload(); void roles.reload(); setChanged(null); setRole(v); }} />}
    </div>
  );
}

function AddRole({ onClose, onSaved }: { onClose: () => void; onSaved: (value: string) => void }) {
  const [label, setLabel] = useState("");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="New role" submitLabel="Add role" size="sm" description="A new role opens nothing until its rights are chosen here." successMessage="Role added"
      onSubmit={async ({ idempotencyKey }) => { const r = await api.post<{ value: string }>("/admin/staff-roles", { label }, { idempotencyKey }); onSaved(r.data.value); return { ...r, message: "Role added" }; }}>
      <Field label="Name" required><Input autoFocus value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} /></Field>
    </FormDialog>
  );
}
