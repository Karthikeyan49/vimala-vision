import { useEffect, useMemo, useState } from "react";
import { useDiscardConfirm, useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Copy, Lock, Plus, Save, ShieldCheck, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { MiniTable } from "@/components/erp/RecordDrawer";
import { Field } from "@/components/raymond/Field";
import { FieldGroup, SwitchRow } from "@/components/forms";
import { Panel } from "@/components/erp/Panel";
import { RecordCombobox } from "@/components/RecordCombobox";
import { StatusBadge } from "@/components/StatusBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { cn } from "@/lib/utils";

export interface Role { role: string; label: string; system: boolean; based_on: string | null; based_on_label: string | null; description: string | null; is_active: boolean; version: number | null; user_count: number; permissions: string[] }
interface RoleDetail extends Role { users: { user_id: number; name: string; email: string | null; phone: string | null; is_active: boolean }[]; difference: { added: string[]; removed: string[] } | null }
interface Perm { key: string; label: string; module: string }
interface Module { key: string; label: string; count: number }
export interface RolesData { roles: Role[]; permissions: Perm[]; modules: Module[] }

/** ST-05 Roles & Permissions — the built-in roles (read-only) and your own roles: what each may do, by module, and who has it. */
export default function Roles() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const confirmDiscard = useDiscardConfirm();
  const [searchParams] = useSearchParams();
  const manage = can("roles.manage");
  const { data, reload } = useFetch<RolesData>("/roles");
  const [sel, setSel] = useState<string | null>(() => searchParams.get("open"));
  const roles = useMemo(() => data?.roles ?? [], [data]);
  useEffect(() => {
    const openKey = searchParams.get("open");
    if (openKey) setSel(openKey);
  }, [searchParams]);
  useEffect(() => { if (!sel && roles.length) setSel(roles.find((r) => !r.system)?.role ?? roles[0].role); }, [roles, sel]);
  return (
    <Screen code="ST-05" title="Roles & Permissions" subtitle="What each kind of user may do" description="Built-in roles stay as they are. Copy one to make your own role, then choose what it may do. Give roles to people in Users & Access."
      actions={manage ? <Button onClick={() => navigate("/settings/roles/new")}><Plus className="h-4 w-4" /> New role</Button> : undefined}>
      <div className="grid items-start gap-5 lg:grid-cols-[260px_1fr]">
        <Panel title="Roles" icon={ShieldCheck} flush><div className="space-y-1 p-2">
          {[["Your roles", roles.filter((r) => !r.system)], ["Built-in", roles.filter((r) => r.system)]].map(([title, list]) => (
            <div key={title as string}>
              <p className="px-2 pb-1 pt-2 text-xs font-semibold text-muted-foreground">{title as string}</p>
              {(list as Role[]).length === 0 && <p className="px-2 pb-2 text-xs text-muted-foreground">None yet — copy a built-in role.</p>}
              {(list as Role[]).map((r) => (
                <button key={r.role} type="button" onClick={() => { if (r.role !== sel) confirmDiscard(() => setSel(r.role)); }}
                  className={cn("flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-left text-sm transition-colors", sel === r.role ? "border-primary bg-primary font-semibold text-primary-foreground shadow-sm" : "border-transparent bg-card hover:border-input hover:bg-muted/60")}>
                  <span className="min-w-0 break-words leading-snug" title={r.label}>{r.label}{!r.is_active && <span className={cn("ml-1 text-xs", sel === r.role ? "text-primary-foreground/80" : "text-muted-foreground")}>(off)</span>}</span>
                  <span className={cn("shrink-0 text-xs", sel === r.role ? "text-primary-foreground/80" : "text-muted-foreground")}>{r.user_count}</span>
                </button>
              ))}
            </div>
          ))}
        </div></Panel>
        {sel && data && <RoleEditor key={sel} roleKey={sel} perms={data.permissions} modules={data.modules} manage={manage} onCopy={(k) => navigate(`/settings/roles/new?based_on=${encodeURIComponent(k)}`)} onChanged={() => void reload()} onDeleted={() => { setSel(null); void reload(); }} />}
      </div>
    </Screen>
  );
}

function RoleEditor({ roleKey, perms, modules, manage, onCopy, onChanged, onDeleted }: { roleKey: string; perms: Perm[]; modules: Module[]; manage: boolean; onCopy: (k: string) => void; onChanged: () => void; onDeleted: () => void }) {
  const { data: r, reload } = useFetch<RoleDetail>(`/roles/${roleKey}`);
  const [f, setF] = useState<{ label: string; description: string; is_active: boolean; permissions: Set<string> } | null>(null);
  const [saving, setSaving] = useState(false);
  const { markClean } = useUnsavedChanges(!!f && !!r && (f.label !== r.label || f.description !== (r.description ?? "") || f.is_active !== r.is_active || f.permissions.size !== r.permissions.length || r.permissions.some((p) => !f.permissions.has(p))), `role-editor-${roleKey}`);
  useEffect(() => { if (r) setF({ label: r.label, description: r.description ?? "", is_active: r.is_active, permissions: new Set(r.permissions) }); }, [r]);
  const byModule = useMemo(() => modules.map((m) => ({ ...m, perms: perms.filter((p) => p.module === m.key) })), [modules, perms]);
  if (!r || !f) return <div className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">Loading…</div>;
  const all = r.permissions.includes("*");
  const editable = manage && !r.system;
  const toggle = (k: string) => { const s = new Set(f.permissions); if (s.has(k)) s.delete(k); else s.add(k); setF({ ...f, permissions: s }); };
  const toggleModule = (keys: string[], on: boolean) => { const s = new Set(f.permissions); keys.forEach((k) => (on ? s.add(k) : s.delete(k))); setF({ ...f, permissions: s }); };
  const dirty = f.label !== r.label || f.description !== (r.description ?? "") || f.is_active !== r.is_active || f.permissions.size !== r.permissions.length || r.permissions.some((p) => !f.permissions.has(p));
  const save = async () => {
    setSaving(true);
    try { const res = await api.put(`/roles/${r.role}`, { label: f.label, description: f.description || null, is_active: f.is_active, permissions: [...f.permissions], version: r.version }); markClean(); toast.success(res.message ?? "Saved"); void reload(); onChanged(); }
    catch (e) { toast.error(errorMessage(e)); } finally { setSaving(false); }
  };
  const remove = async () => {
    if (!(await confirmAction({ title: `Delete the role ${r.label}?`, body: "This unused custom role and its permission settings will be deleted.", confirmLabel: "Delete", destructive: true }))) return;
    try { await api.delete(`/roles/${r.role}`); toast.success("Role deleted"); onDeleted(); } catch (e) { toast.error(errorMessage(e)); }
  };
  const added = new Set(r.difference?.added ?? []);
  return (
    <div className="min-w-0 space-y-5">
    <Panel icon={ShieldCheck}
      title={<span className="flex flex-wrap items-center gap-2">{r.label}{r.system ? <Badge variant="outline" className="gap-1"><Lock className="h-3 w-3" /> Built-in</Badge> : <StatusBadge value={r.is_active ? "active" : "inactive"} />}</span>}
      subtitle={<>{r.description ?? (r.based_on_label ? `Made from ${r.based_on_label}` : "")}{r.based_on_label && r.description ? ` · made from ${r.based_on_label}` : ""} · {r.user_count} user{r.user_count === 1 ? "" : "s"}</>}
      action={<>
          {manage && <Button size="sm" variant="outline" onClick={() => onCopy(r.role)}><Copy className="h-4 w-4" /> Copy as new role</Button>}
          {editable && r.user_count === 0 && <Button size="sm" variant="destructiveOutline" onClick={remove}><Trash2 className="h-4 w-4" /> Delete</Button>}
          {editable && <Button size="sm" onClick={save} disabled={!dirty || saving}><Save className="h-4 w-4" /> Save</Button>}
      </>}>
      {editable && (
        <div className="grid gap-3 sm:grid-cols-[1fr_2fr]">
          <Field label="Name"><Input value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder="e.g. Floor supervisor" /></Field>
          <Field label="What it is for"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="e.g. Manages shifts and checklists" /></Field>
          <SwitchRow label="In use" hint="A role that is off cannot be given to users" checked={f.is_active} onChange={(v) => setF({ ...f, is_active: v })} />
        </div>
      )}
      {r.difference && (r.difference.added.length > 0 || r.difference.removed.length > 0) && (
        <p className="rounded-md bg-muted px-3 py-2 text-xs">Compared with {r.based_on_label}: <strong className="text-success">{r.difference.added.length} added</strong>, <strong className="text-destructive">{r.difference.removed.length} taken away</strong> (saved version).</p>
      )}
      {all ? <p className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm">This role may do everything, including what is added later.</p> : (
        <div className="grid gap-3 md:grid-cols-2">
          {byModule.filter((m) => m.perms.length).map((m) => {
            const keys = m.perms.map((p) => p.key);
            const on = keys.filter((k) => f.permissions.has(k)).length;
            return (
              <div key={m.key} className="rounded-lg border p-3">
                <div className="mb-1.5 flex items-center justify-between">
                  <p className="text-sm font-semibold">{m.label} <span className="font-normal text-muted-foreground">{on}/{keys.length}</span></p>
                  {editable && <label className="flex items-center gap-1.5 text-xs"><Checkbox checked={on === keys.length ? true : on > 0 ? "indeterminate" : false} onCheckedChange={(v) => toggleModule(keys, v === true)} /> All</label>}
                </div>
                <div className="space-y-1">
                  {m.perms.map((p) => (
                    <label key={p.key} title={p.key} className={cn("flex items-start gap-2 text-sm", !editable && "cursor-default")}>
                      <Checkbox className="mt-0.5" disabled={!editable} checked={f.permissions.has(p.key)} onCheckedChange={() => toggle(p.key)} />
                      <span className="min-w-0">{p.label}{added.has(p.key) && <Badge className="ml-1 bg-success/10 text-xs text-success hover:bg-success/10">added</Badge>}</span>
                    </label>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {r.difference && r.difference.removed.length > 0 && <p className="text-xs text-muted-foreground">Taken away from {r.based_on_label}: {r.difference.removed.map((k) => perms.find((p) => p.key === k)?.label ?? k).join(", ")}.</p>}
    </Panel>
      <Panel title="Users with this role" icon={Users}>
        <MiniTable rows={r.users} empty="Nobody has this role yet. Give it to someone in Users & Access." columns={[
          { label: "Name", render: (u) => u.name }, { label: "Email / phone", render: (u) => [u.email, u.phone].filter(Boolean).join(" · ") || "—" }, { label: "Status", render: (u) => <StatusBadge value={u.is_active ? "active" : "inactive"} /> }]} />
      </Panel>
    </div>
  );
}

/** A new role as the form starts it. */
// eslint-disable-next-line react-refresh/only-export-components
export const newRoleForm = (basedOn: string | null = null): Record<string, any> => ({
  label: "",
  based_on: basedOn ?? "",
  description: "",
});

/** Create a role: on its own page from ST-05 (RoleFormPage); FormDialog draws it as a page there. */
export function RoleForm({
  form,
  setForm,
  roles,
  onDone,
}: {
  form: Record<string, any>;
  setForm: (f: Record<string, any> | null) => void;
  roles: Role[];
  onDone: (key: string) => void;
}) {
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && setForm(null)}
      title="New role"
      size="sm"
      submitLabel="Create role"
      onFieldErrors={setErrors}
      description="It starts with what the copied role may do. You can change that after."
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post<Role>(
          "/roles",
          { label: form.label, based_on: form.based_on || null, description: form.description || null },
          { idempotencyKey },
        );
        onDone(r.data.role);
        return r;
      }}
    >
      <FieldGroup title="Role" icon={ShieldCheck}>
      <Field label="Name" required error={errors.label}>
        <Input autoFocus value={form.label ?? ""} onChange={(e) => set("label", e.target.value)} placeholder="e.g. Senior cashier" />
      </Field>
      <Field label="Copy of" error={errors.based_on}>
        <RecordCombobox
          value={form.based_on ?? ""}
          onChange={(v) => set("based_on", v)}
          placeholder="Start empty"
          searchPlaceholder="Search role…"
          options={[
            { value: "", label: "Start empty" },
            ...roles.filter((r) => r.role !== "owner").map((r) => ({ value: r.role, label: r.label })),
          ]}
        />
      </Field>
      <Field label="What it is for" error={errors.description} className="sm:col-span-2">
        <Input value={form.description ?? ""} onChange={(e) => set("description", e.target.value)} placeholder="e.g. Handles counter billing and exchanges" />
      </Field>
      </FieldGroup>
    </FormDialog>
  );
}
