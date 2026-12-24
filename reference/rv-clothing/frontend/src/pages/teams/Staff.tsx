import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Pencil, Plus } from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { Checks } from "@/components/erp/RecordDrawer";
import { LocationSelect, PagedRecordCombobox } from "@/components/erp/Pickers";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { ListExport } from "@/components/raymond/ListExport";
import { EXPORTS } from "@/lib/exportColumns";
import { ChoiceChips, CodeInput, DateInput, FieldGroup, MoneyInput, NumberStepper, PhoneInput, SegmentedControl, SwitchRow } from "@/components/forms";
import { RecordCombobox } from "@/components/RecordCombobox";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useServerList } from "@/hooks/useServerList";
import { useFetch } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { useAuth } from "@/contexts/AuthContext";

export interface StaffRow {
  id: number; code: string; name: string; phone: string | null; role_title: string | null; department: string; location_id: number | null; location_name: string | null;
  user_id: number | null; login_name: string | null; login_email: string | null; is_salesperson: boolean; commission_pct: number; supervisor_id: number | null; supervisor_name: string | null;
  is_active: boolean; version: number;
  // HR (database/020_hr.sql): personal and bank details for staff.manage / payroll.view, pay terms for payroll.view only.
  joining_date?: string | null; exit_date?: string | null; dob?: string | null; gender?: string | null; address?: string | null; id_proof_type?: string | null; id_proof_no?: string | null;
  emergency_name?: string | null; emergency_phone?: string | null; bank_name?: string | null; bank_account?: string | null; bank_ifsc?: string | null; weekly_off_day?: number | null; shift_hours?: number | null;
  work_shift_id?: number | null; work_shift_name?: string | null;
  salary_type?: "monthly" | "daily" | "piece_rate"; monthly_salary?: number; daily_rate?: number; overtime_rate?: number; pf_applicable?: boolean; esi_applicable?: boolean;
}
const ID_PROOFS: [string, string][] = [["aadhaar", "Aadhaar"], ["pan", "PAN"], ["voter_id", "Voter ID"], ["driving_licence", "Driving licence"], ["passport", "Passport"], ["other", "Other"]];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DEPARTMENTS: [string, string][] = [["sales", "Sales"], ["operations", "Operations"], ["production", "Production"], ["marketing", "Marketing"], ["design", "Design"], ["accounts", "Accounts"], ["other", "Other"]];

/** Default starting values for a new staff member (MD-08). */
// eslint-disable-next-line react-refresh/only-export-components
export const newStaff = (over: Partial<StaffRow> = {}): Partial<StaffRow> => ({
  department: "sales",
  is_salesperson: true,
  commission_pct: 1,
  is_active: true,
  ...over,
});

/**
 * MD-08 Staff — the people on the shop floor: salespeople chosen on a bill (commission), shop
 * staff who get the daily checklists, field agents. A login is optional (a cleaner needs none).
 */
export default function Staff() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const list = useServerList<StaffRow>(listFetcher("/staff"), { defaultSort: "name", filterKeys: ["status", "department", "location_id", "salesperson"], defaultFilters: { status: "active" }, tabKeys: ["salesperson", "status"] });
  const tab = list.filters.status === "inactive" ? "inactive" : list.filters.salesperson === "1" ? "sales" : "";
  const columns: Column<StaffRow>[] = [
    { key: "name", label: "Name", sortKey: "name", render: (r) => <div data-list-cell=""><p><strong>{r.name}</strong><small>{r.code}{r.role_title ? ` · ${r.role_title}` : ""}</small></p></div> },
    { key: "dept", label: "Team", sortKey: "department", render: (r) => DEPARTMENTS.find(([k]) => k === r.department)?.[1] ?? r.department },
    { key: "where", label: "Works at", sortKey: "location", render: (r) => r.location_name ?? "Every location" },
    { key: "sales", label: "Salesperson", align: "right", render: (r) => r.is_salesperson ? <span className="font-semibold tabular-nums">{r.commission_pct}%</span> : "—" },
    { key: "sup", label: "Supervisor", render: (r) => r.supervisor_name ?? "—" },
    { key: "login", label: "Login", render: (r) => r.login_name ? <span>{r.login_name}<span className="block text-xs text-muted-foreground">{r.login_email}</span></span> : <span className="text-muted-foreground">No login</span> },
    { key: "state", label: "Status", render: (r) => <StatusBadge value={r.is_active ? "active" : "inactive"} /> },
  ];
  return (
    <Screen code="MD-08" title="Staff" subtitle="Everyone who works for you" description="Salespeople earn a commission on their bills. Shop staff get daily checklists. A login is optional."
      actions={<>
        <ListExport spec={EXPORTS.staff} list={list} />
        {can("staff.manage") && <Button onClick={() => navigate("/teams/staff/new")}><Plus className="h-4 w-4" /> Add staff</Button>}
      </>}>
      <div>
        <ListTabs ariaLabel="Staff" value={tab} onValueChange={(v) => list.setFilters(v === "sales" ? { salesperson: "1", status: "active" } : v === "inactive" ? { salesperson: "", status: "inactive" } : { salesperson: "", status: "active" })}
          tabs={[{ value: "", label: "Everyone" }, { value: "sales", label: "Salespeople" }, { value: "inactive", label: "Left" }]} />
        <ListShell list={list} columns={columns} searchPlaceholder="Name, code or phone…" rowHref={can("staff.manage") ? (r) => `/teams/staff/${r.id}/edit` : undefined} rowLabel={(r) => r.name} itemLabel="staff" empty="No staff here"
          mainFilter={<LocationSelect aria-label="Works at" create={false} types={["warehouse", "shop", "stall", "unit"]} placeholder="Every location" value={Number(list.filters.location_id) || null} onChange={(id) => list.setFilter("location_id", id ? String(id) : "")} />}
          moreFilters={<NativeSelect aria-label="Team" value={list.filters.department ?? ""} onChange={(v) => list.setFilter("department", v)} placeholder="Every team" options={DEPARTMENTS.map(([v, l]) => ({ value: v, label: l }))} />}
          rowActions={can("staff.manage") ? (r) => <DropdownMenuItem onSelect={() => navigate(`/teams/staff/${r.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem> : undefined} />
      </div>
      <Checks items={["A salesperson is chosen on the counter bill (F3); the commission report adds it up.", "Checklists are assigned to staff here; their supervisor verifies them.", "Someone who leaves is marked as left — their bills and checklists keep their name."]} />
    </Screen>
  );
}

/** MD-08 staff form — the list's Add / Edit, and "+ New staff member" in a staff picker (same fields). onDone gets the saved id. */
export function StaffForm({ start, onClose, onDone, onDirtyChange }: { start: Partial<StaffRow>; onClose: () => void; onDone: (id?: number) => void; onDirtyChange?: (dirty: boolean) => void }) {
  const { can } = useAuth();
  const [f, setF] = useState<Partial<StaffRow>>(start);
  const baseline = useRef<string>(JSON.stringify(start));
  const set = (patch: Partial<StaffRow>) => setF({ ...f, ...patch });
  useEffect(() => {
    onDirtyChange?.(JSON.stringify(f) !== baseline.current);
  }, [f, onDirtyChange]);
  const seePay = can("payroll.view");
  const editPay = can("payroll.manage");
  const seePersonal = can(["staff.manage", "payroll.view"]);
  // The list has no personal / pay fields: load the full record when editing.
  useEffect(() => {
    if (!start.id) return;
    api.get<StaffRow>(`/staff/${start.id}`).then((r) => {
      const base = JSON.parse(baseline.current) as Partial<StaffRow>;
      baseline.current = JSON.stringify({ ...r.data, ...Object.fromEntries(Object.entries(base).filter(([k]) => !(k in r.data))) });
      setF((cur) => ({ ...r.data, ...Object.fromEntries(Object.entries(cur).filter(([k]) => !(k in r.data))) }));
    }).catch(() => undefined);
  }, [start.id]);
  const shifts = useFetch<{ id: number; name: string; start_time: string; end_time: string; is_active: boolean }[]>("/work-shifts");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={f.id ? `Edit ${f.name}` : "Add staff"} size="lg" submitLabel={f.id ? "Save" : "Add"} disabled={!f.name?.trim()}
      onSubmit={async () => {
        const body = { code: f.code || null, name: f.name, phone: f.phone || null, role_title: f.role_title || null, department: f.department, location_id: f.location_id || null,
          user_id: f.user_id || null, is_salesperson: !!f.is_salesperson, commission_pct: f.is_salesperson ? f.commission_pct ?? 0 : 0, supervisor_id: f.supervisor_id || null,
          is_active: f.is_active ?? true, ...(f.id ? { version: f.version } : {}),
          joining_date: f.joining_date || null, ...(f.id ? { exit_date: f.exit_date || null } : {}), weekly_off_day: f.weekly_off_day ?? null, shift_hours: f.shift_hours || null, work_shift_id: f.work_shift_id || null,
          ...(seePersonal ? { dob: f.dob || null, gender: f.gender || null, address: f.address || null, id_proof_type: f.id_proof_type || null, id_proof_no: f.id_proof_no || null,
            emergency_name: f.emergency_name || null, emergency_phone: f.emergency_phone || null, bank_name: f.bank_name || null, bank_account: f.bank_account || null, bank_ifsc: f.bank_ifsc || null } : {}),
          ...(editPay ? { salary_type: f.salary_type ?? "monthly", monthly_salary: f.monthly_salary ?? 0, daily_rate: f.daily_rate ?? 0, overtime_rate: f.overtime_rate ?? 0, pf_applicable: !!f.pf_applicable, esi_applicable: !!f.esi_applicable } : {}) };
        const r = f.id ? await api.put(`/staff/${f.id}`, body) : await api.post("/staff", body);
        onDone((r.data as { id?: number } | null)?.id ?? f.id);
        return r;
      }}>
      <FieldGroup title="Person" cols={2}>
        <Field label="Name" required><Input autoFocus value={f.name ?? ""} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Karthik M" /></Field>
        <Field label="Mobile"><PhoneInput value={f.phone ?? ""} onChange={(v) => set({ phone: v })} /></Field>
        <Field label="Role" hint="Salesman, cleaner, field agent…"><Input value={f.role_title ?? ""} onChange={(e) => set({ role_title: e.target.value })} placeholder="e.g. Senior salesman" /></Field>
        <Field label="Works at"><LocationSelect value={f.location_id ?? null} onChange={(v) => set({ location_id: v })} types={["warehouse", "shop", "stall", "unit"]} placeholder="Every location" /></Field>
        <Field label="Team" className="sm:col-span-2"><ChoiceChips ariaLabel="Team" value={f.department ?? "sales"} onChange={(d) => set({ department: d as string })} options={DEPARTMENTS.map(([v, l]) => ({ value: v, label: l }))} /></Field>
        {f.id && <SwitchRow label="Still working here" checked={f.is_active ?? true} onChange={(v) => set({ is_active: v })} />}
      </FieldGroup>
      <FieldGroup title="Sales, checklists and login" cols={2}>
        <SwitchRow label="Salesperson" hint="Chosen on counter bills; earns a commission on them" checked={!!f.is_salesperson} onChange={(v) => set({ is_salesperson: v })} />
        {f.is_salesperson && <Field label="Commission on the bill"><NumberStepper value={String(f.commission_pct ?? 0)} onChange={(v) => set({ commission_pct: Number(v) || 0 })} uom="%" step={0.5} max={50} /></Field>}
        <Field label="Supervisor" hint="Checks their checklist">
          <PagedRecordCombobox<{ id: number; name: string }>
            path="/staff/options" params={{ exclude_id: f.id }} limitKey="limit" emptyOption={{ value: "", label: "None" }}
            toOption={(p) => ({ value: String(p.id), label: p.name })}
            value={f.supervisor_id ? String(f.supervisor_id) : ""}
            onChange={(v) => set({ supervisor_id: v ? Number(v) : null })}
            placeholder="None"
            searchPlaceholder="Search staff…"
            selectedOption={f.supervisor_id && f.supervisor_name ? { value: String(f.supervisor_id), label: f.supervisor_name } : null}
          />
        </Field>
        {can("users.manage") && <Field label="Login" hint="Only for people who use the Staff app or the ERP">
          <PagedRecordCombobox<{ user_id: number; name: string; role_label: string }>
            path="/users" emptyOption={{ value: "", label: "No login" }}
            toOption={(u) => ({ value: String(u.user_id), label: u.name, hint: u.role_label })}
            value={f.user_id ? String(f.user_id) : ""}
            onChange={(v) => set({ user_id: v ? Number(v) : null })}
            placeholder="No login"
            searchPlaceholder="Search user…"
            selectedOption={f.user_id && f.login_name ? { value: String(f.user_id), label: f.login_name, hint: f.login_email } : null}
          />
        </Field>}
      </FieldGroup>
      {seePay && (
        <FieldGroup title={`Pay${editPay ? "" : " (view only)"}`} cols={3}>
          <Field label="Paid by"><SegmentedControl size="sm" value={f.salary_type ?? "monthly"} onChange={(v) => editPay && set({ salary_type: v })} options={([["monthly", "Month"], ["daily", "Day"], ["piece_rate", "Piece rate (stage wages)"]] as const).map(([value, label]) => ({ value, label, disabled: !editPay, hint: !editPay ? "View only — requires pay edit permission" : undefined }))} /></Field>
          {(f.salary_type ?? "monthly") === "monthly"
            ? <Field label="Monthly salary (₹)"><MoneyInput disabled={!editPay} value={String(f.monthly_salary ?? "")} onChange={(v) => set({ monthly_salary: Number(v || 0) })} /></Field>
            : f.salary_type === "daily"
              ? <Field label="Daily wage (₹)"><MoneyInput disabled={!editPay} value={String(f.daily_rate ?? "")} onChange={(v) => set({ daily_rate: Number(v || 0) })} /></Field>
              : <p className="self-center text-sm text-muted-foreground sm:col-span-2">Paid for the pieces they finish at Work card stages — no monthly salary or daily rate.</p>}
          <Field label="Overtime per hour (₹)"><MoneyInput disabled={!editPay} value={String(f.overtime_rate ?? "")} onChange={(v) => set({ overtime_rate: Number(v || 0) })} /></Field>
          <SwitchRow label="PF applies" disabled={!editPay} title={!editPay ? "View only — requires pay edit permission" : undefined} checked={!!f.pf_applicable} onChange={(v) => editPay && set({ pf_applicable: v })} />
          <SwitchRow label="ESI applies" disabled={!editPay} title={!editPay ? "View only — requires pay edit permission" : undefined} checked={!!f.esi_applicable} onChange={(v) => editPay && set({ esi_applicable: v })} />
        </FieldGroup>
      )}
      <FieldGroup title="Working days and shift" cols={4} collapsible summary="Joining date, weekly off, shift">
        <Field label="Joined on"><DateInput value={f.joining_date ?? ""} onChange={(v) => set({ joining_date: v })} /></Field>
        {f.id && <Field label="Last working day" hint="When someone leaves"><DateInput value={f.exit_date ?? ""} onChange={(v) => set({ exit_date: v })} /></Field>}
        <Field label="Weekly off"><NativeSelect value={f.weekly_off_day ?? ""} onChange={(v) => set({ weekly_off_day: v === "" ? null : Number(v) })} placeholder="The usual day" options={[{ value: "", label: "The usual day" }, ...WEEKDAYS.map((d, i) => ({ value: i, label: d }))]} /></Field>
        <Field label="Work shift">
          <RecordCombobox
            value={f.work_shift_id ? String(f.work_shift_id) : ""}
            onChange={(v) => set({ work_shift_id: v ? Number(v) : null })}
            placeholder="Usual timing"
            searchPlaceholder="Search shift…"
            selectedOption={f.work_shift_id && f.work_shift_name ? { value: String(f.work_shift_id), label: f.work_shift_name } : null}
            options={[{ value: "", label: "Usual timing" }, ...(shifts.data ?? []).filter((s) => s.is_active || s.id === f.work_shift_id).map((s) => ({ value: String(s.id), label: `${s.name} (${s.start_time.slice(0, 5)}–${s.end_time.slice(0, 5)})` }))]}
          />
        </Field>
        <Field label="Shift hours"><NumberStepper allowDecimal step={0.5} uom="hrs" min={0} placeholder="8" value={f.shift_hours ?? ""} onChange={(v) => { const n = Number(v); set({ shift_hours: v === "" || Number.isNaN(n) ? null : n }); }} /></Field>
      </FieldGroup>
      {seePersonal && (
        <FieldGroup title="Personal details" cols={3} collapsible summary="Birthday, ID proof, address, emergency contact">
          <Field label="Date of birth"><DateInput value={f.dob ?? ""} presets={[]} onChange={(v) => set({ dob: v })} /></Field>
          <Field label="Gender"><ChoiceChips allowClear value={f.gender ?? ""} onChange={(v) => set({ gender: String(v) || null })} options={[{ value: "male", label: "Male" }, { value: "female", label: "Female" }, { value: "other", label: "Other" }]} /></Field>
          <Field label="ID proof"><div className="flex gap-1.5"><div className="w-32 shrink-0"><NativeSelect value={f.id_proof_type ?? ""} onChange={(v) => set({ id_proof_type: v || null })} placeholder="Type" options={ID_PROOFS.map(([v, l]) => ({ value: v, label: l }))} /></div><Input className="max-w-xs" value={f.id_proof_no ?? ""} onChange={(e) => set({ id_proof_no: e.target.value })} placeholder="e.g. 1234 5678 9012" /></div></Field>
          <Field label="Address" className="sm:col-span-3"><Textarea rows={2} value={f.address ?? ""} onChange={(e) => set({ address: e.target.value })} placeholder="e.g. 14 Anna Salai, Karur 639001" /></Field>
          <Field label="Emergency contact"><Input value={f.emergency_name ?? ""} onChange={(e) => set({ emergency_name: e.target.value })} placeholder="e.g. Meena" /></Field>
          <Field label="Their phone"><PhoneInput value={f.emergency_phone ?? ""} onChange={(v) => set({ emergency_phone: v })} /></Field>
        </FieldGroup>
      )}
      {seePersonal && (
        <FieldGroup title="Bank for salary" cols={3} collapsible summary={f.bank_account ? `${f.bank_name || "Bank"} …${f.bank_account.slice(-4)}` : "Not filled yet"}>
          <Field label="Bank"><Input value={f.bank_name ?? ""} onChange={(e) => set({ bank_name: e.target.value })} placeholder="e.g. State Bank of India" /></Field>
          <Field label="Account number"><Input className="max-w-xs font-mono" inputMode="numeric" value={f.bank_account ?? ""} onChange={(e) => set({ bank_account: e.target.value.replace(/\D/g, "") })} placeholder="e.g. 123456789012" /></Field>
          <Field label="IFSC"><CodeInput length={11} value={f.bank_ifsc ?? ""} onChange={(v) => set({ bank_ifsc: v })} placeholder="SBIN0001234" /></Field>
        </FieldGroup>
      )}
    </FormDialog>
  );
}
