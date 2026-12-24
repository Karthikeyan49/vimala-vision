import { useEffect, useMemo, useState } from "react";
import { Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PhoneField } from "@/components/PhoneField";
import { PHONE_ERROR, isValidPhone } from "@/lib/phone";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { ModulePermissionPicker } from "@/components/ModulePermissionPicker";
import { staffAccessApi } from "@/lib/api/mptv/accessControl";
import { STAFF_ROLE_BLURBS } from "@/lib/mptv";
import type { AccessLevel, AccessModule, StaffLogin } from "@/types/mptv/accessControl";
import type { Employee } from "@/types/mptv/employees";

/**
 * Create or edit one staff login, and set what that person may open.
 *
 * The two decisions are made together on purpose. Access used to be set per
 * ROLE on a separate screen, which meant creating a login and deciding what it
 * could see were different jobs on different days — and the day they came apart
 * is the day somebody got a login with a role's full access because nobody
 * went back to the other screen.
 *
 * Role and modules are still separate fields, because they answer separate
 * questions. The role is the job: it decides the ticket lifecycle (who may
 * raise, diagnose, resolve) and it cannot be expressed as a list of pages. The
 * module map is the reach: which pages this particular person opens, and
 * whether they may change what is on them. Two L2 Technicals can share the job
 * and not the reach, which is exactly what could not be said before.
 */

interface StaffLoginDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The login being changed. null creates a new one. */
  editing: StaffLogin | null;
  /** Employees with no login yet — the only ones a new login can be made for. */
  employees: Employee[];
  modules: AccessModule[];
  roles: Array<{ value: string; label: string; configurable: boolean; phone_only?: boolean; full_access?: boolean }>;
  /** Preselects the employee, for the "Create login" button on the Staff tab. */
  presetEmployeeId?: number | null;
  onSaved: () => void;
}

const EMPTY = { employee_id: "", staff_role: "l1_helpdesk", email: "", phone: "", password: "" };

/** Every module Hidden — what a brand-new login starts from. */
function allHidden(modules: AccessModule[]): Record<string, AccessLevel> {
  return Object.fromEntries(modules.map((m) => [m.key, "hidden" as AccessLevel]));
}

/** The person's current map, with everything they do not have marked Hidden. */
function levelsFrom(modules: AccessModule[], granted: Record<string, string>): Record<string, AccessLevel> {
  return Object.fromEntries(modules.map((m) => [
    m.key,
    (granted[m.key] === "edit" || granted[m.key] === "view" ? granted[m.key] : "hidden") as AccessLevel,
  ]));
}

export function StaffLoginDialog({
  open, onOpenChange, editing, employees, modules, roles, presetEmployeeId, onSaved,
}: StaffLoginDialogProps) {
  const [form, setForm]   = useState({ ...EMPTY });
  const [levels, setLevels] = useState<Record<string, AccessLevel>>({});
  const [saving, setSaving] = useState(false);
  /** True once the owner has stopped following the role and set this person up. */
  const [custom, setCustom] = useState(false);

  const roleMeta = roles.find((r) => r.value === form.staff_role);
  /*
   * Whether this login gets a module section at all.
   *
   * A phone-only role does not, even though its grants are real and editable in
   * Access Control. What a technician's phone may read and change is a decision
   * about the ROLE — every technician runs the same four screens — and this
   * dialog is for the exception: one person given something their job title does
   * not normally carry. There is no such exception worth making for a login that
   * never opens the system, and offering the grid here would put "give this one
   * technician User Management" a click away.
   *
   * The server refuses those two modules for a phone-only role on both write
   * paths, so this is the honest face of a real rule rather than a hidden
   * control.
   */
  const phoneOnly = roleMeta?.phone_only ?? false;
  // An admin login is the owner-level bypass: full access, no module map to pick.
  const fullAccess = roleMeta?.full_access ?? false;
  const configurable = (roleMeta ? roleMeta.configurable : true) && !phoneOnly;

  // Reset every time the dialog opens, so a cancelled edit never leaks into the
  // next one — the fields here decide who can see payroll.
  useEffect(() => {
    if (!open) return;
    if (editing) {
      setForm({
        employee_id: String(editing.employee_id),
        staff_role:  editing.staff_role,
        email:       editing.email ?? "",
        phone:       editing.phone,
        password:    "",
      });
      setLevels(levelsFrom(modules, editing.permissions));
      setCustom(editing.custom);
      return;
    }
    const preset = presetEmployeeId ? employees.find((e) => e.id === presetEmployeeId) : undefined;
    setForm({
      ...EMPTY,
      employee_id: preset ? String(preset.id) : "",
      staff_role:  preset?.staff_role ?? EMPTY.staff_role,
      email:       preset?.email ?? "",
      phone:       preset?.phone ?? "",
    });
    setLevels(allHidden(modules));
    setCustom(true);
  }, [open, editing, presetEmployeeId, employees, modules]);

  const selectedEmployee = useMemo(
    () => employees.find((e) => String(e.id) === form.employee_id),
    [employees, form.employee_id],
  );

  /*
   * The Role is asked first, and it narrows the Employee list.
   *
   * The two fields were the other way round and independent: every employee
   * without a login was offered, and picking one OVERWROTE the role with
   * whatever that person's record said. So the order of the two boxes silently
   * decided the answer — set the role, pick a person, and the role you set was
   * gone. Asking the job first and then who is doing it matches how the
   * question is actually put, and the role can no longer be undone by the field
   * below it.
   */
  const employeesForRole = useMemo(
    () => employees.filter((e) => e.staff_role === form.staff_role),
    [employees, form.staff_role],
  );

  const set = (k: keyof typeof EMPTY, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const onRolePicked = (v: string) => {
    setForm((f) => {
      const stillListed = employees.some((e) => String(e.id) === f.employee_id && e.staff_role === v);
      if (stillListed || !f.employee_id) return { ...f, staff_role: v };
      // The person chosen is not in the new role's list, so they are dropped —
      // and their email and phone go with them. Left behind, the next save
      // would file one person's contact details against another's login.
      return { ...f, staff_role: v, employee_id: "", email: "", phone: "" };
    });
  };

  const onEmployeePicked = (v: string) => {
    const employee = employees.find((e) => String(e.id) === v);
    setForm((f) => ({
      ...f,
      employee_id: v,
      // The contact details already exist on the employee record. Copying them
      // in beats retyping a phone number that has to match, and either can
      // still be corrected before saving.
      email: employee?.email ?? f.email,
      phone: employee?.phone ?? f.phone,
      // `staff_role` is deliberately NOT taken from the employee any more: it is
      // the field that produced this list, so reading it back from the result
      // could only ever agree with itself or overwrite what was just asked.
    }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing && !form.employee_id) { toast.error("Choose the employee this login belongs to"); return; }
    if (!form.phone.trim()) { toast.error("Phone is required — it is the login ID when there is no email"); return; }
    if (!isValidPhone(form.phone)) { toast.error(PHONE_ERROR); return; }
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      toast.error("Email is not valid"); return;
    }
    if (!editing && form.password.length < 8) { toast.error("Password must be at least 8 characters"); return; }
    if (editing && form.password && form.password.length < 8) {
      toast.error("Password must be at least 8 characters"); return;
    }

    setSaving(true);
    try {
      // An empty map is the server's signal to drop the override and follow the
      // role — which is what "Follow the role defaults" means here. A person the
      // owner has set up individually always sends a full map, Hidden included.
      const permissions = configurable && custom ? levels : {};

      if (editing) {
        await staffAccessApi.update(editing.user_id, {
          staff_role: form.staff_role,
          email:      form.email.trim(),
          phone:      form.phone.trim(),
          ...(form.password ? { password: form.password } : {}),
          permissions,
        });
        toast.success(`${editing.name} updated`);
      } else {
        const res = await staffAccessApi.create({
          employee_id: Number(form.employee_id),
          staff_role:  form.staff_role,
          email:       form.email.trim(),
          phone:       form.phone.trim(),
          password:    form.password,
          permissions,
        });
        toast.success(res.message ?? "Login created");
      }
      onOpenChange(false);
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!saving) onOpenChange(v); }}>
      <DialogContent
        className="max-w-2xl max-h-[90vh] overflow-y-auto"
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{editing ? `Edit ${editing.name}` : "Add Staff User"}</DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* The role is the JOB, not the menu. It decides the ticket
                lifecycle — who may raise one, who may resolve it — which no
                list of pages can express, so it stays its own field. It is
                asked first because it decides who the next box may offer. */}
            <div className="space-y-1.5 sm:col-span-2">
              <Label>Role <span className="text-destructive">*</span></Label>
              <Select value={form.staff_role} onValueChange={onRolePicked}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent searchPlaceholder="Search roles…" emptyText="No role matches">
                  {roles.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {STAFF_ROLE_BLURBS[form.staff_role] ?? "Decides what this person may do with a ticket."}
              </p>
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <Label>Employee <span className="text-destructive">*</span></Label>
              {editing ? (
                <Input value={editing.name} disabled />
              ) : (
                <Select value={form.employee_id} onValueChange={onEmployeePicked}>
                  <SelectTrigger><SelectValue placeholder="Select employee" /></SelectTrigger>
                  <SelectContent className="max-h-72" searchPlaceholder="Search employees…" emptyText="No one matches">
                    {employeesForRole.length === 0 && (
                      <SelectItem value="__none" disabled>
                        {employees.length === 0
                          ? "Everyone on staff already has a login"
                          : `No ${roleMeta?.label ?? "staff"} is waiting for a login`}
                      </SelectItem>
                    )}
                    {employeesForRole.map((e) => (
                      <SelectItem key={e.id} value={String(e.id)}>
                        {e.name}{e.designation ? ` — ${e.designation}` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {/* Says WHY the list is short, rather than leaving an empty box to
                  read as a broken dropdown. */}
              {!editing && (
                <p className="text-xs text-muted-foreground">
                  {selectedEmployee?.hub_name
                    ? selectedEmployee.hub_name
                    : `${employeesForRole.length} ${roleMeta?.label ?? "staff"}${employeesForRole.length === 1 ? "" : "s"} without a login yet`}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="sl-email">Email <span className="text-muted-foreground">(optional)</span></Label>
              <Input id="sl-email" type="email" value={form.email}
                     onChange={(e) => set("email", e.target.value)}
                     placeholder="Leave blank if they have none" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sl-phone">Phone <span className="text-destructive">*</span></Label>
              <PhoneField id="sl-phone" value={form.phone} onChange={(v) => set("phone", v)} />
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="sl-pass">
                {editing ? "New password" : "Password"}{" "}
                {editing
                  ? <span className="text-muted-foreground">(leave blank to keep the current one)</span>
                  : <span className="text-destructive">*</span>}
              </Label>
              {/* Plain text on purpose: whoever creates the account reads it
                  back over the phone, and a field they cannot see is how wrong
                  passwords get handed out. */}
              <Input id="sl-pass" type="text" value={form.password}
                     onChange={(e) => set("password", e.target.value)}
                     placeholder={editing ? "Leave blank to keep current" : "Min 8 characters"} />
              <p className="text-xs text-muted-foreground">
                Visible so you can read it out. Ask them to change it after the first sign-in.
              </p>
            </div>

            <div className="sm:col-span-2 rounded-lg border bg-muted/30 p-3 text-sm">
              <p className="text-muted-foreground">They will sign in with</p>
              <p className="mt-0.5 break-all font-medium text-card-foreground">
                {form.email.trim() || form.phone.trim() || "—"}
                <span className="ml-2 text-xs font-normal text-muted-foreground">
                  {form.email.trim() ? "(email)" : "(phone — no email given)"}
                </span>
              </p>
            </div>
          </div>

          {configurable ? (
            <div className="space-y-3 border-t pt-4">
              {!custom ? (
                // Following the role is a real answer, not an empty form. Said
                // plainly, with one button to leave it, so nobody has to guess
                // whether blank badges mean "nothing" or "not set".
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
                  <div>
                    <p className="text-sm font-medium text-card-foreground">
                      Following the {roleMeta?.label ?? "role"} defaults
                    </p>
                    {/* The role's own defaults are edited in Access Control,
                        for every role including Field Technician. This screen is
                        for the exception: one person who needs something their
                        job title does not normally carry. */}
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      They get whatever the {roleMeta?.label ?? "role"} normally gets. Use
                      "Set for this person" to give them something different.
                    </p>
                  </div>
                  <Button type="button" variant="outline" size="sm" onClick={() => setCustom(true)}>
                    Set for this person
                  </Button>
                </div>
              ) : (
                <>
                  {editing?.custom === false && (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/30 bg-primary/5 p-3">
                      <p className="text-xs text-muted-foreground">
                        Starting from the {roleMeta?.label ?? "role"} defaults. Saving pins these to{" "}
                        {editing.name} — later changes to the role will not move them.
                      </p>
                      <Button type="button" variant="ghost" size="sm" onClick={() => setCustom(false)}>
                        <RotateCcw className="h-3.5 w-3.5" /> Keep following the role
                      </Button>
                    </div>
                  )}
                  {editing?.custom && (
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <p className="text-xs text-muted-foreground">
                        Set for {editing.name} individually.
                      </p>
                      <Button type="button" variant="ghost" size="sm" onClick={() => setCustom(false)}>
                        <RotateCcw className="h-3.5 w-3.5" /> Go back to the role defaults
                      </Button>
                    </div>
                  )}
                  <ModulePermissionPicker
                    modules={modules}
                    value={levels}
                    onChange={setLevels}
                    disabled={saving}
                  />
                </>
              )}
            </div>
          ) : fullAccess ? (
            <div className="rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm text-muted-foreground border-t">
              An <span className="font-medium text-card-foreground">Admin</span> has full access —
              this login opens and edits every module and can manage other staff logins and access.
              There is no module map to set; it is the owner-level account.
            </div>
          ) : (
            <div className="rounded-lg border bg-muted/30 p-3 text-sm text-muted-foreground border-t">
              A <span className="font-medium text-card-foreground">{roleMeta?.label ?? "Field Technician"}</span>{" "}
              uses the phone portal — four screens built around the job loop, and no
              access to the system. {phoneOnly
                ? "What those screens may read and change is set for the whole role in Access Control."
                : "There is nothing to set here."}
            </div>
          )}

          <div className="flex gap-2 border-t pt-4">
            <Button type="button" variant="outline" className="flex-1" disabled={saving}
                    onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" className="flex-1" disabled={saving}>
              {saving
                ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</>
                : (editing ? "Save changes" : "Create user")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
