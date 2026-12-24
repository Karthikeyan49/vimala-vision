import { useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Check, CheckCircle2, Download, KeyRound, Layers, MapPin, Pencil, ShieldCheck, User, UserPlus, UserX } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { Checks, DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { ListExport } from "@/components/raymond/ListExport";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { FilterSelect } from "@/components/FilterSelect";
import { DateRangeInput, FieldGroup, PhoneInput, SwitchRow } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { EXPORTS } from "@/lib/exportColumns";
import { formatDateTime, humanise } from "@/lib/format";
import { Panel } from "@/components/erp/Panel";

const USERS_ROUTE = "/settings/users";

export interface UserRow { id: number; user_id: number; name: string; email: string | null; phone: string | null; role: string; role_label: string; all_locations: boolean; pos_allowed: boolean; approver_level: number; is_active: boolean; last_login_at: string | null; sites: string | null; location_ids: number[]; version: number }
interface AuditChange { field: string; from: unknown; to: unknown }
interface AuditRow { id: number; created_at: string; user_id?: number | null; user_name: string | null; action: string; entity: string | null; entity_id: number | null; old_value: string | null; new_value: string | null; changes?: AuditChange[]; ip_address: string | null }
interface AuditFacets { entities?: string[]; actions?: string[]; users?: { id: number; name: string }[]; retention_months_recommended?: number }

const DEFAULT_AUDIT_ENTITIES = [
  "stock_adjustments", "price_rules", "payments", "purchase_orders", "goods_receipts",
  "stock_transfers", "work_orders", "sales_orders", "pos_bills", "users", "settings",
  "items", "parties", "approval_requests", "import_jobs", "backup_log", "school_strength", "sales_history",
];

function fmtAuditVal(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function summarizeChanges(r: AuditRow): string {
  if (r.changes?.length) {
    return r.changes
      .slice(0, 4)
      .map((c) => (c.from !== null && c.from !== undefined ? `${c.field}: ${fmtAuditVal(c.from)} → ${fmtAuditVal(c.to)}` : `${c.field}: ${fmtAuditVal(c.to)}`))
      .join(" · ") + (r.changes.length > 4 ? ` (+${r.changes.length - 4} more)` : "");
  }
  return [r.old_value ? `${r.old_value} →` : null, r.new_value].filter(Boolean).join(" ") || "—";
}

const csvCell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

// eslint-disable-next-line react-refresh/only-export-components
export const blankUserForm = (): Record<string, any> => ({
  name: "",
  email: "",
  phone: "",
  role: "cashier",
  all_locations: false,
  location_ids: [],
  pos_allowed: true,
  is_active: true,
  password: "",
});

// eslint-disable-next-line react-refresh/only-export-components
export const userToForm = (r: UserRow): Record<string, any> => ({
  user_id: r.user_id,
  name: r.name,
  email: r.email ?? "",
  phone: r.phone ?? "",
  role: r.role,
  location_ids: r.location_ids,
  all_locations: r.all_locations,
  pos_allowed: r.pos_allowed,
  is_active: r.is_active,
  version: r.version,
  password: "",
});

const emptyListFetcher = <T,>() => Promise.resolve({ success: true as const, data: [] as T[], pagination: { page: 1, per_page: 25, total: 0, total_pages: 1, sort: "", dir: "asc" as const } });

/** ST-01 Users & Access — access by job role and operating location; every stock and payment edit is audited. */
export default function UsersAccess() {
  const { user: me, can } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const canManageUsers = can("users.manage");
  const canViewAudit = can(["audit.view", "users.manage"]);
  const defaultTab = canManageUsers ? "users" : "audit";
  const rawTab = params.get("tab") ?? defaultTab;
  const tab = !canManageUsers && rawTab !== "audit" ? "audit" : rawTab;
  const setTab = (t: string) => { const p = new URLSearchParams(params); if (t === defaultTab) p.delete("tab"); else p.set("tab", t); p.delete("page"); setParams(p, { replace: true }); };

  const users = useServerList<UserRow>(canManageUsers ? listFetcher("/users") : emptyListFetcher<UserRow>, { defaultSort: "name", filterKeys: ["status", "role"] });
  const audit = useServerList<AuditRow, { facets?: AuditFacets }>(
    canViewAudit ? listFetcher("/audit-log") : emptyListFetcher<AuditRow>,
    { defaultSort: "date", defaultDir: "desc", filterKeys: ["entity", "user_id", "action", "entity_id", "from", "to"] },
  );
  const { options } = useReference();
  const [selectedAudit, setSelectedAudit] = useState<AuditRow | null>(null);
  const [exportingAudit, setExportingAudit] = useState(false);

  const auditFacets = audit.summary?.facets;
  const entityOptions = useMemo(() => {
    const merged = Array.from(new Set([...(auditFacets?.entities ?? []), ...DEFAULT_AUDIT_ENTITIES])).sort();
    return merged.map((e) => ({ value: e, label: humanise(e) }));
  }, [auditFacets?.entities]);

  const actorOptions = useMemo(() => [
    { value: "system", label: "System" },
    ...(auditFacets?.users ?? []).map((u) => ({ value: String(u.id), label: u.name })),
  ], [auditFacets?.users]);

  const exportAuditCsv = async () => {
    setExportingAudit(true);
    try {
      const res = await api.get<AuditRow[]>("/audit-log", {
        ...audit.filters,
        search: audit.search || undefined,
        per_page: 500,
        page: 1,
      });
      const rows = res.data ?? [];
      const header = ["When", "Actor", "Action", "Record", "Record ID", "Changes", "IP"];
      const lines = [
        header.join(","),
        ...rows.map((r) => [
          r.created_at,
          r.user_name ?? "System",
          r.action,
          r.entity ?? "",
          r.entity_id ?? "",
          summarizeChanges(r),
          r.ip_address ?? "",
        ].map((v) => csvCell(String(v))).join(",")),
      ];
      const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `audit-log-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(`Exported ${rows.length} audit entries`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setExportingAudit(false);
    }
  };

  const disable = async (u: UserRow, active: boolean) => {
    if (!active && !(await confirmAction({ title: `Disable ${u.name}?`, body: "Their active sessions will end immediately.", confirmLabel: "Disable", destructive: true }))) return;
    try { await api.put(`/users/${u.user_id}`, { ...u, is_active: active, location_ids: u.location_ids }); toast.success(active ? "Enabled" : "Disabled — their sessions ended"); users.reload(); } catch (e) { toast.error(errorMessage(e)); }
  };
  const columns: Column<UserRow>[] = [
    { key: "name", label: "User", sortKey: "name", render: (r) => <div data-list-cell=""><p><strong>{r.name}</strong><small>{[r.email, r.phone].filter(Boolean).join(" · ")}</small></p></div> },
    { key: "role", label: "Role", sortKey: "role", render: (r) => r.role_label },
    { key: "sites", label: "Locations", render: (r) => r.sites ?? "—" },
    { key: "pos", label: "Counter billing", render: (r) => (r.pos_allowed ? <Check className="h-4 w-4 text-success" /> : "—") },
    { key: "login", label: "Last login", sortKey: "login", render: (r) => formatDateTime(r.last_login_at) },
    { key: "status", label: "Status", render: (r) => <StatusBadge value={r.is_active ? "active" : "inactive"} /> },
  ];
  const auditCols: Column<AuditRow>[] = [
    { key: "when", label: "When", sortKey: "date", render: (r) => formatDateTime(r.created_at) },
    { key: "who", label: "Who", render: (r) => <><span className="font-medium">{r.user_name ?? "System"}</span>{r.ip_address && <span className="block text-xs text-muted-foreground">{r.ip_address}</span>}</> },
    { key: "what", label: "Action", render: (r) => humanise(r.action) },
    { key: "on", label: "Record", render: (r) => <>{r.entity ? humanise(r.entity) : "—"}{r.entity_id ? ` #${r.entity_id}` : ""}</> },
    { key: "change", label: "Change", render: (r) => <span className="line-clamp-2 max-w-md text-xs text-muted-foreground" title={summarizeChanges(r)}>{summarizeChanges(r)}</span> },
  ];

  const tabs = [
    ...(canManageUsers ? [{ value: "users", label: "Users", count: users.pagination?.total }, { value: "roles", label: "Roles" }] : []),
    ...(canViewAudit ? [{ value: "audit", label: "Audit log", count: audit.pagination?.total }] : []),
  ];

  return (
    <Screen code="ST-01" title="Users & Access" subtitle="Who can sign in, what they may do, and where" description="Give each person a role and their locations. Every change to stock, payments and settings is kept in the audit log."
      actions={<>
        {tab === "users" && canManageUsers && <ListExport spec={EXPORTS.users} list={users} />}
        {tab === "audit" && canViewAudit && (
          <Button variant="outline" onClick={() => void exportAuditCsv()} disabled={exportingAudit}>
            <Download className="h-4 w-4" /> Export CSV
          </Button>
        )}
        {canManageUsers && <Button onClick={() => navigate("/settings/users/new")}><UserPlus className="h-4 w-4" /> Invite user</Button>}
      </>}>
      <div>
        <ListTabs ariaLabel="Access" value={tab} onValueChange={setTab} tabs={tabs} />
        {tab === "users" && canManageUsers && <ListShell list={users} columns={columns} searchPlaceholder="Search name, email or mobile…" itemLabel="users" empty="No users here" rowHref={(r) => `${USERS_ROUTE}/${r.user_id}/edit`} rowLabel={(r) => r.name}
          mainFilter={<FilterSelect icon={ShieldCheck} value={users.filters.role} onChange={(v) => users.setFilter("role", v === "all" ? "" : v)} allLabel="All roles" options={options("roles").map((o) => ({ value: String(o.value), label: o.label }))} />}
          moreFilters={<FilterSelect icon={CheckCircle2} value={users.filters.status} onChange={(v) => users.setFilter("status", v === "all" ? "" : v)} allLabel="All users" options={[{ value: "active", label: "Active" }, { value: "disabled", label: "Disabled" }]} />}
          rowActions={(r) => r.user_id === me?.user_id || !canManageUsers || (r.role === "owner" && me?.role !== "owner") ? null : <>
            <DropdownMenuItem onSelect={() => navigate(`${USERS_ROUTE}/${r.user_id}/edit`, { state: { user: r } })}><Pencil className="h-4 w-4" /> Change permissions</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => disable(r, !r.is_active)}><UserX className="h-4 w-4" /> {r.is_active ? "Disable" : "Enable"}</DropdownMenuItem>
          </>} />}
        {tab === "roles" && canManageUsers && <RolesMatrix />}
        {tab === "audit" && canViewAudit && (
          <ListShell
            list={audit}
            columns={auditCols}
            searchPlaceholder="Action, record, person or value…"
            itemLabel="entries"
            onRowClick={(r) => setSelectedAudit(r)}
            rowLabel={(r) => humanise(r.action)}
            mainFilter={<>
                <FilterSelect icon={Layers} value={audit.filters.entity} onChange={(v) => audit.setFilter("entity", v === "all" ? "" : v)} allLabel="Every record type" options={entityOptions} />
                <DateRangeInput
                  presets={["today", "month", "fy"]}
                  from={audit.filters.from ?? ""}
                  to={audit.filters.to ?? ""}
                  onChange={(f, t) => audit.setFilters({ from: f, to: t })}
                />
            </>}
            moreFilters={<>
                <FilterSelect icon={User} value={audit.filters.user_id} onChange={(v) => audit.setFilter("user_id", v === "all" ? "" : v)} allLabel="Every person" options={actorOptions} />
                {!!auditFacets?.actions?.length && (
                  <FilterSelect icon={CheckCircle2} value={audit.filters.action} onChange={(v) => audit.setFilter("action", v === "all" ? "" : v)} allLabel="Every action" options={auditFacets.actions.map((a) => ({ value: a, label: humanise(a) }))} />
                )}
                <Input
                  aria-label="Record ID"
                  inputMode="numeric"
                  className="max-w-[10rem]"
                  placeholder="Record number"
                  value={audit.filters.entity_id ?? ""}
                  onChange={(e) => audit.setFilter("entity_id", e.target.value.replace(/\D/g, ""))}
                />
            </>}
          />
        )}
      </div>
      <Checks items={["Shop staff cannot change head-office prices.", "A disabled user is signed out at once.", "The audit log shows who changed quantities, prices and payments. Passwords and keys are hidden. Keep at least 12 months online."]} />

      <RecordDrawer
        open={selectedAudit !== null}
        onOpenChange={(o) => !o && setSelectedAudit(null)}
        title={selectedAudit ? humanise(selectedAudit.action) : "Audit entry"} eyebrow="Audit log" icon={ShieldCheck}
      >
        {selectedAudit && (
          <>
            <Facts cols={2} items={[
              ["Who", selectedAudit.user_name ?? "System"],
              ["Record", selectedAudit.entity ? `${humanise(selectedAudit.entity)}${selectedAudit.entity_id ? ` #${selectedAudit.entity_id}` : ""}` : "—"],
              ["When", formatDateTime(selectedAudit.created_at)],
              ["IP address", selectedAudit.ip_address],
            ]} />
            {selectedAudit.changes && selectedAudit.changes.length > 0 ? (
              <DrawerSection title="What changed">
                <MiniTable rows={selectedAudit.changes} empty="No changes recorded" columns={[
                  { label: "Field", render: (c) => humanise(c.field) },
                  { label: "Before", render: (c) => <span className="break-words text-muted-foreground">{fmtAuditVal(c.from)}</span> },
                  { label: "After", render: (c) => <span className="break-words font-medium">{fmtAuditVal(c.to)}</span> },
                ]} />
              </DrawerSection>
            ) : (
              <DrawerSection title="Saved values">
                <div className="space-y-2 text-xs">
                  {selectedAudit.old_value && <div><p className="font-semibold text-muted-foreground">Before</p><pre className="overflow-x-auto whitespace-pre-wrap break-all rounded border bg-muted/30 p-2 font-mono">{selectedAudit.old_value}</pre></div>}
                  {selectedAudit.new_value && <div><p className="font-semibold text-muted-foreground">After</p><pre className="overflow-x-auto whitespace-pre-wrap break-all rounded border bg-muted/30 p-2 font-mono">{selectedAudit.new_value}</pre></div>}
                  {!selectedAudit.old_value && !selectedAudit.new_value && <p className="text-muted-foreground">No values were recorded.</p>}
                </div>
              </DrawerSection>
            )}
          </>
        )}
      </RecordDrawer>
    </Screen>
  );
}

export function UserForm({ form, setForm, onDone }: { form: Record<string, any>; setForm: (f: Record<string, any> | null) => void; onDone: () => void }) {
  const { user: me } = useAuth();
  const { locations } = useReference();
  const roles = useFetch<{ roles: { role: string; label: string; permissions: string[]; is_active?: boolean }[]; permissions: { key: string; label: string; module: string }[] }>("/roles");
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  const perms = roles.data?.roles.find((r) => r.role === form.role)?.permissions ?? [];
  const rolePerms = (roles.data?.permissions ?? []).filter((p) => perms.includes(p.key));
  const editing = !!form.user_id;
  const isOwner = me?.role === "owner";
  const fullLocationScope = isOwner || !!me?.all_locations;
  const myLocations = new Set(me?.locations.map((location) => location.id));
  const myPermissions = new Set<string>(me?.permissions);
  const roleOptions = (roles.data?.roles ?? []).filter((role) =>
    (role.is_active !== false || (editing && role.role === form.role))
      && (isOwner || (role.role !== "owner" && role.permissions.every((permission) => myPermissions.has(permission)))),
  ).map((role) => ({ value: role.role, label: role.label }));
  const validRole = roleOptions.some((role) => role.value === form.role);
  const visibleLocations = locations.filter((l) => l.is_active && l.type !== "online" && (fullLocationScope || myLocations.has(l.id)));
  return (
    <FormDialog open onOpenChange={(o) => !o && setForm(null)} title={editing ? `Edit ${form.name}` : "Invite user"} size="lg" submitLabel={editing ? "Save user" : "Invite user"}
      disabled={!validRole}
      description={editing ? "Changing the role, locations or password signs the user out everywhere so the new access applies at once." : undefined}
      onSubmit={async () => {
        const body = { ...form, email: form.email || null, phone: form.phone || null, password: form.password || null };
        const r = editing ? await api.put(`/users/${form.user_id}`, body) : await api.post("/users", body);
        onDone();
        return r;
      }}>
      <FieldGroup title="Person" icon={User}>
        <Field label="Full name" required><Input autoFocus value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Aravind S" /></Field>
        <Field label="Role" required hint="What the person may do and approve comes from the role.">
          <NativeSelect value={validRole ? form.role : ""} options={roleOptions} onChange={(v) => set("role", v)} />
        </Field>
        <Field label="Mobile (login)"><PhoneInput value={form.phone} onChange={(v) => set("phone", v)} /></Field>
        <Field label="Email (login)"><Input type="email" value={form.email} onChange={(e) => set("email", e.target.value)} placeholder="e.g. aravind@rvclothing.in" /></Field>
      </FieldGroup>
      <FieldGroup title="Locations" icon={MapPin} cols={1}>
        <Field label="Works at" required>
          {fullLocationScope && <div className="mb-2">
            <SwitchRow label="All locations (head office)" checked={!!form.all_locations || form.role === "owner"} disabled={form.role === "owner"} onChange={(v) => set("all_locations", v)} />
          </div>}
          {!form.all_locations && form.role !== "owner" && (
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {visibleLocations.map((l) => (
                <label key={l.id} className="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm"><Checkbox checked={form.location_ids.includes(l.id)} onCheckedChange={(v) => set("location_ids", v ? [...form.location_ids, l.id] : form.location_ids.filter((x: number) => x !== l.id))} /> {l.name} <span className="ml-auto text-xs text-muted-foreground">{humanise(l.type)}</span></label>
              ))}
            </div>
          )}
        </Field>
      </FieldGroup>
      <FieldGroup title="Sign in" icon={KeyRound}>
        <Field label={editing ? "New password" : "Initial password"} required={!editing} className="sm:col-span-2" hint={editing ? "Leave empty to keep the old one. At least 8 characters." : "At least 8 characters, with letters and numbers"}><Input type="password" value={form.password} onChange={(e) => set("password", e.target.value)} autoComplete="new-password" /></Field>
        <SwitchRow label="Can bill at the counter" checked={!!form.pos_allowed} onChange={(v) => set("pos_allowed", v)} />
        <SwitchRow label="Active" checked={!!form.is_active} onChange={(v) => set("is_active", v)} />
      </FieldGroup>
      <FieldGroup title="What this role may do" icon={ShieldCheck} cols={1} collapsible summary={rolePerms.length ? `${rolePerms.length} permissions` : undefined}>
        <div className="flex flex-wrap gap-1">
          {rolePerms.map((p) => <span key={p.key} className="rounded bg-muted px-1.5 py-0.5 text-xs">{p.label}</span>)}
        </div>
      </FieldGroup>
    </FormDialog>
  );
}

function RolesMatrix() {
  const { data } = useFetch<{ roles: { role: string; label: string; permissions: string[] }[]; permissions: { key: string; label: string; module: string }[] }>("/roles");
  if (!data) return null;
  return (
    <Panel title="What each role may do" subtitle="The role decides what a person may do. Their locations decide where." icon={ShieldCheck} flush>
      <div className="overflow-x-auto"><table className="w-full text-sm">
        <thead className="sticky top-0 bg-muted/60"><tr><th className="px-3 py-2 text-left">Permission</th>{data.roles.map((r) => <th key={r.role} className="px-2 py-2 text-center font-medium">{r.label}</th>)}</tr></thead>
        <tbody>{data.permissions.map((p) => (
          <tr key={p.key} className="border-t"><td className="px-3 py-1.5"><span title={p.key}>{p.label}</span></td>
            {data.roles.map((r) => <td key={r.role} className="text-center">{r.permissions.includes(p.key) ? <Check className="mx-auto h-3.5 w-3.5 text-success" /> : ""}</td>)}</tr>
        ))}</tbody>
      </table></div>
    </Panel>
  );
}
