import { useEffect, useMemo, useState } from "react";
import { Loader2, Pencil, Plus, Search, Shield, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { StaffLoginDialog } from "@/components/StaffLoginDialog";
import { staffAccessApi } from "@/lib/api/mptv/accessControl";
import { employeeApi } from "@/lib/api/mptv/employees";
import { cn } from "@/lib/utils";
import type { AccessModule, StaffLogin } from "@/types/mptv/accessControl";
import type { Employee } from "@/types/mptv/employees";

/**
 * Who may open what — req.md §5.1, set by the owner.
 *
 * One list of logins, with a form behind each: the role, the contact details,
 * the password, and a badge per module. Everything about one person on one
 * screen, which is where the question is actually asked — somebody is joining,
 * or has moved desks, and what matters is what THAT person may open.
 *
 * A "Role Defaults" view used to sit beside this, setting what a role gets
 * before anyone is singled out. It was removed at the owner's request; the
 * per-role rows still exist server-side and still apply, they are simply no
 * longer edited here.
 *
 * Admin and Field Technician are absent and the page says why: the
 * owner has everything, and the technician runs a fixed four-screen portal with
 * no menu to hide. An omission with no explanation reads as a missing feature.
 */

export function AccessControlPanel() {
  // One view, so no tab strip: a single tab is a label pretending to be a choice.
  return <StaffUsersPanel />;
}

// ── Staff users ──────────────────────────────────────────────────────────────

function StaffUsersPanel() {
  const [staff, setStaff]         = useState<StaffLogin[]>([]);
  const [modules, setModules]     = useState<AccessModule[]>([]);
  const [roles, setRoles]         = useState<Array<{
    value: string; label: string; configurable: boolean; phone_only?: boolean; full_access?: boolean;
  }>>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [loading, setLoading]     = useState(true);
  const [seats, setSeats]         = useState<{ limit: number; used: number } | null>(null);

  const [formOpen, setFormOpen]   = useState(false);
  const [editing, setEditing]     = useState<StaffLogin | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<StaffLogin | null>(null);
  const [removing, setRemoving]   = useState(false);
  const [togglingId, setTogglingId] = useState<number | null>(null);
  /*
   * Finding one login among all of them.
   *
   * This list is every staff account there is, drawn as one undivided column.
   * Once a client has more than a screenful, the only way to reach a person is
   * to scroll and read — so the two questions actually asked of this page,
   * "who are the technicians" and "where is Balaraman", had no answer here even
   * though the Employees list next door answers both. Same two controls, same
   * order, so the pair read as one screen.
   *
   * Both filter in the browser: the whole list is already loaded, so a round
   * trip to narrow what is in memory would only make it slower.
   */
  const [roleFilter, setRoleFilter] = useState("all");
  const [query, setQuery] = useState("");

  const load = async () => {
    setLoading(true);
    try {
      const [access, people] = await Promise.all([
        staffAccessApi.list(),
        employeeApi.list({ per_page: "all" }),
      ]);
      setStaff(access.data.staff ?? []);
      setModules(access.data.modules ?? []);
      setRoles(access.data.roles ?? []);
      setSeats(access.data.login_limit ?? null);
      // Only people without a login can be given one — offering the rest would
      // be offering a second account for the same person.
      setEmployees((people.data ?? []).filter((e) => !e.user_id));
    } catch (err) {
      toast.error("Could not load staff access: " + (err instanceof Error ? err.message : "Unknown error"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  /**
   * Optimistic so the switch answers at once, reverted if the call fails.
   * Suspending a login is an everyday action and belongs on a control you can
   * flip both ways — a badge that only ever went one direction left nobody a
   * way to turn an account back on.
   */
  const setActive = async (user: StaffLogin, next: boolean) => {
    setTogglingId(user.user_id);
    setStaff((list) => list.map((u) => (u.user_id === user.user_id ? { ...u, is_active: next } : u)));
    try {
      await staffAccessApi.update(user.user_id, { is_active: next });
      toast.success(next ? `${user.name} activated` : `${user.name} deactivated`);
    } catch (err) {
      setStaff((list) => list.map((u) => (u.user_id === user.user_id ? { ...u, is_active: !next } : u)));
      toast.error(err instanceof Error ? err.message : "Could not change status");
    } finally {
      setTogglingId(null);
    }
  };

  const removeLogin = async (user: StaffLogin) => {
    setRemoving(true);
    try {
      await staffAccessApi.remove(user.user_id);
      toast.success(`${user.name}'s login was removed`);
      setConfirmDelete(null);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not remove that login");
    } finally {
      setRemoving(false);
    }
  };

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return staff.filter((u) => {
      if (roleFilter !== "all" && u.staff_role !== roleFilter) return false;
      if (!q) return true;
      // Everything on the row is searchable, because any of it is what somebody
      // remembers — the name, the number they sign in with, their hub.
      return [u.name, u.login_id, u.email, u.phone, u.designation, u.hub_name, u.role_label]
        .some((field) => (field ?? "").toLowerCase().includes(q));
    });
  }, [staff, roleFilter, query]);

  const atLimit = !!seats && seats.used >= seats.limit;
  const openCreate = () => { setEditing(null); setFormOpen(true); };
  const openEdit = (user: StaffLogin) => { setEditing(user); setFormOpen(true); };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Manage staff logins and what each person may open.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          {seats && (
            <span className={cn("text-sm", atLimit ? "font-medium text-destructive" : "text-muted-foreground")}>
              {seats.used} of {seats.limit} logins used
            </span>
          )}
          {/* The server refuses past the limit too; this says so before the form. */}
          <Button onClick={openCreate} disabled={loading || atLimit}
                  title={atLimit ? `The limit is ${seats?.limit} logins — remove one to add another` : undefined}>
            <Plus className="h-4 w-4" /> Add Staff User
          </Button>
        </div>
      </div>
      {atLimit && (
        <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          All {seats?.limit} logins are in use. Remove a login that is no longer needed to add another —
          switching one off keeps its seat.
        </p>
      )}

      <div className="rounded-xl border bg-card shadow-sm">
        <div data-list-filters="" className="flex flex-wrap items-center justify-between gap-3 border-b p-4">
          <h2 className="text-base font-semibold text-card-foreground">
            Staff Users
            {!loading && (
              <span className="ml-2 text-xs font-normal text-muted-foreground">
                {visible.length === staff.length
                  ? `${staff.length} login${staff.length === 1 ? "" : "s"}`
                  : `${visible.length} of ${staff.length}`}
              </span>
            )}
          </h2>
          <div className="flex flex-wrap items-center gap-3">
            <Select value={roleFilter} onValueChange={setRoleFilter}>
              <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
              {/* Built from the roles the server sent, not a second hardcoded
                  list — a role added there appears here without an edit. */}
              <SelectContent searchPlaceholder="Search roles…" emptyText="No role matches">
                <SelectItem value="all">All roles</SelectItem>
                {roles.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}
              </SelectContent>
            </Select>
            <div className="relative w-56">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input className="pl-9" placeholder="Name, email, phone…"
                     value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
          </div>
        </div>
        <div className="divide-y">
          {loading && Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="flex items-center gap-4 p-4">
              <Skeleton className="h-8 w-8 rounded-full" />
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-4 w-56" />
              <Skeleton className="ml-auto h-5 w-24" />
            </div>
          ))}

          {/* "None yet" and "none match" are different facts, and telling them
              apart is the difference between creating a login and clearing a
              filter. */}
          {!loading && staff.length === 0 && (
            <p className="p-8 text-center text-sm text-muted-foreground">
              No staff logins yet. Click "Add Staff User" to create one.
            </p>
          )}
          {!loading && staff.length > 0 && visible.length === 0 && (
            <p className="p-8 text-center text-sm text-muted-foreground">
              No staff login matches this filter.
            </p>
          )}

          {!loading && visible.map((user) => (
            <div key={user.user_id} className="flex flex-wrap items-center gap-4 p-4">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10">
                <Shield className="h-4 w-4 text-primary" />
              </div>

              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-card-foreground">{user.name}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {user.login_id}
                  {user.login_via === "phone" && " (phone — no email on record)"}
                  {user.designation ? ` · ${user.designation}` : ""}
                  {user.hub_name ? ` · ${user.hub_name}` : ""}
                </p>
              </div>

              <Badge className="border bg-blue-50 text-xs text-blue-600 border-blue-200">
                {user.role_label}
              </Badge>

              {/* Whether this person's access is their own or their role's. It
                  is the first thing to check when two people with the same job
                  title see different menus. */}
              <Badge
                className={cn(
                  "border text-xs",
                  user.full_access
                    ? "bg-primary/10 text-primary border-primary/20"
                    : user.custom
                      ? "bg-amber-50 text-amber-700 border-amber-200"
                      : "bg-gray-100 text-gray-500 border-gray-200",
                )}
                title={user.full_access
                  ? "Owner-level admin — opens and edits everything"
                  : user.custom
                    ? "Set for this person individually"
                    : `Follows the ${user.role_label} defaults`}
              >
                {user.full_access
                  ? "Full access"
                  : user.configurable
                    ? (user.custom ? "Custom access" : "Role defaults")
                    : "Phone portal"}
              </Badge>

              <div className="flex shrink-0 items-center gap-2">
                <Switch
                  checked={user.is_active}
                  disabled={togglingId === user.user_id}
                  onCheckedChange={(v) => setActive(user, v)}
                  aria-label={user.is_active ? `Deactivate ${user.name}` : `Activate ${user.name}`}
                />
                <span className={cn("w-14 text-xs", user.is_active ? "text-emerald-600" : "text-muted-foreground")}>
                  {user.is_active ? "Active" : "Inactive"}
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <Button variant="ghost" size="icon" title={`Edit ${user.name}`} onClick={() => openEdit(user)}>
                  <Pencil className="h-4 w-4" />
                </Button>
                <Button variant="ghost" size="icon" title="Remove login" onClick={() => setConfirmDelete(user)}>
                  <Trash2 className="h-4 w-4 text-destructive" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      </div>

      <StaffLoginDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        editing={editing}
        employees={employees}
        modules={modules}
        roles={roles}
        onSaved={load}
      />

      <AlertDialog open={confirmDelete !== null} onOpenChange={(o) => { if (!o && !removing) setConfirmDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {confirmDelete?.name}'s login?</AlertDialogTitle>
            <AlertDialogDescription>
              The login and its module permissions go for good — this cannot be undone. Their staff
              record stays, with their attendance, payroll and job history, and a new login can be
              created for them later. To suspend somebody temporarily, switch them to Inactive instead.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removing}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={removing}
              onClick={(e) => {
                // Radix closes on click; the dialog has to stay open while the
                // request is in flight or the spinner has nowhere to live.
                e.preventDefault();
                if (confirmDelete) void removeLogin(confirmDelete);
              }}
            >
              {removing ? <><Loader2 className="h-4 w-4 animate-spin" /> Removing…</> : "Remove login"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
