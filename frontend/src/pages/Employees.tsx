import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Eye, List, Loader2, MoreVertical, Pencil, Plus, Power, Search, Trash2, UserRound } from "lucide-react";
import { toast } from "sonner";
import { ListAvatar } from "@/components/ListAvatar";
import { RecordListPage } from "@/components/RecordListPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PhoneField } from "@/components/PhoneField";
import { PHONE_ERROR, isValidPhone } from "@/lib/phone";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { SearchableMultiSelect } from "@/components/ui/searchable-multi-select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmDeleteDialog } from "@/components/ConfirmDeleteDialog";
import { employeeApi } from "@/lib/api/mptv/employees";
import { hubApi } from "@/lib/api/mptv/hubs";
import { machineApi, machineMovementApi } from "@/lib/api/mptv/machines";
import { dash, humanise, STAFF_ROLE_LABELS, statusClass } from "@/lib/mptv";
import { RoleCombobox } from "@/components/RoleCombobox";
import { useStaffRoles } from "@/hooks/useStaffRoles";
import { cn } from "@/lib/utils";
import type { Employee } from "@/types/mptv/employees";
import type { Hub } from "@/types/mptv/hubs";
import type { Machine, MachineMovement } from "@/types/mptv/machines";
import { useServerList } from "@/hooks/useServerList";
import { SortableHeader } from "@/components/SortableHeader";
import { PaginationBar } from "@/components/PaginationBar";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { FormPage } from "@/components/FormPage";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import type { ExportColumn } from "@/lib/exportCsv";
import { EmailField } from "@/components/EmailField";
import { EMAIL_ERROR, isValidOptionalEmail } from "@/lib/email";

/**
 * Staff (req.md §2 roles, §9.2 hub mapping).
 * A Field Technician must be mapped to a Hub — §9.3's assignment logic picks
 * technicians by hub, so one without a hub can never be chosen.
 */
export default function Employees() {
  const navigate = useNavigate();
  const [hubs, setHubs]         = useState<Hub[]>([]);

  const list = useServerList<Employee>(employeeApi.list, {
    defaultSort: "id",
    defaultDir: "desc",
    filterKeys: ["staff_role", "status", "hub_id"],
  });

  const [exportOpen, setExportOpen] = useState(false);
  const exportColumns: Array<ExportColumn<Employee>> = [
    { key: "name", label: "Name", value: (r) => r.name },
    { key: "role", label: "Role", value: (r) => r.staff_role },
    { key: "hub", label: "Hub", value: (r) => r.hub_name },
    { key: "phone", label: "Phone", value: (r) => r.phone },
    { key: "email", label: "Email", value: (r) => r.email },
    { key: "designation", label: "Designation", value: (r) => r.designation },
    { key: "status", label: "Status", value: (r) => r.status },
    /* The fields the matching report offers and this list did not. The two
       were written separately and drifted, so the same question asked from
       the page and from Reports produced different spreadsheets. All of
       this is already on the row; nothing extra is fetched. */
    { key: "department", label: "Department", value: (r) => r.department ?? "", offByDefault: true },
    { key: "dob",     label: "Date of birth", value: (r) => r.date_of_birth ?? "", offByDefault: true },
    { key: "doj",     label: "Date of joining", value: (r) => r.date_of_joining ?? "", offByDefault: true },
    { key: "pan",     label: "PAN",        value: (r) => r.pan_no ?? "", offByDefault: true },
    { key: "epf",     label: "EPF number", value: (r) => r.epf_no ?? "", offByDefault: true },
    { key: "bank",    label: "Bank",       value: (r) => r.bank_name ?? "", offByDefault: true },
    { key: "account", label: "Account no", value: (r) => r.bank_account_no ?? "", offByDefault: true },
    { key: "ifsc",    label: "IFSC",       value: (r) => r.bank_ifsc ?? "", offByDefault: true },
    { key: "account_name", label: "Account holder", value: (r) => r.bank_account_name ?? "", offByDefault: true },
    { key: "blood",   label: "Blood group", value: (r) => r.blood_group ?? "", offByDefault: true },
    { key: "address", label: "Address",    value: (r) => r.address ?? "", offByDefault: true },
    // Aadhaar is masked here and absent from the report entirely, which is
    // the one difference between the two lists that is deliberate.
    { key: "notes",   label: "Notes",      value: (r) => r.notes ?? "", offByDefault: true },
    { key: "created_at", label: "Joined",  value: (r) => r.created_at ?? "", offByDefault: true },
  ];

  useEffect(() => { hubApi.list({ per_page: "all" }).then((r) => setHubs(r.data ?? [])).catch(() => undefined); }, []);

  const [deleting, setDeleting] = useState<Employee | null>(null);

  /**
   * Flip between active and inactive without opening the form.
   *
   * Not behind a confirm: it is one click to undo, and a dialog on a reversible
   * switch trains people to dismiss dialogs. This is also the action that
   * "Delete" used to perform under the wrong name — the API's DELETE only ever
   * set the status, which is why the menu now offers both and they do different
   * things.
   */
  const toggleStatus = async (e: Employee) => {
    const next = e.status === "active" ? "inactive" : "active";
    try {
      await employeeApi.update(e.id, { status: next });
      toast.success(`${e.name} is now ${next}`);
      list.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not change status");
    }
  };

  const handleDelete = async () => {
    if (!deleting) return;
    try {
      await employeeApi.purge(deleting.id);
      toast.success("Employee deleted");
      setDeleting(null);
      list.reload();
    } catch (err) {
      // The server refuses with a 409 that names what is in the way — open
      // tickets, machines still checked out. Worth reading, so it stays up.
      toast.error(err instanceof Error ? err.message : "Delete failed");
    }
  };

  /** The roles the filter offers — the six built in, plus any the owner added. */
  const { roles } = useStaffRoles();

  /**
   * Counted by its own query, not from `list.rows`. The list is a page now, so
   * counting what is loaded would report "3 technicians" whenever the page
   * happened to hold three — a number that changes as you turn pages.
   */
  const [technicians, setTechnicians] = useState(0);
  useEffect(() => {
    employeeApi.list({ staff_role: "field_technician", status: "active", per_page: "all" })
      .then((r) => setTechnicians((r.data ?? []).length))
      .catch(() => undefined);
  }, [list.pagination?.total]);

  return (
    <RecordListPage>
      <ConfirmDeleteDialog
        open={deleting !== null}
        onOpenChange={(open) => { if (!open) setDeleting(null); }}
        onConfirm={() => void handleDelete()}
        title={deleting ? `Delete ${deleting.name}?` : "Delete staff member?"}
        description="This removes the staff record along with their attendance, leave and compliance history. Somebody who has simply left should be made inactive instead — that keeps their history readable. This cannot be undone."
      />

      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Staff</h1>
          <p className="text-sm text-muted-foreground mt-1">
            {technicians} active field technician{technicians === 1 ? "" : "s"} across {hubs.length} hubs
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={() => navigate("/employees/new")}>
            <Plus className="h-4 w-4" /> Add Staff
          </Button>
          <ExportMenu onExport={() => setExportOpen(true)} ariaLabel="More staff actions" />
        </div>
      </div>

      <div data-list-card="" className="bg-card rounded-xl border shadow-sm">
        <div data-list-filters="" className="p-4 border-b flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-card-foreground">All Staff</h2>
          <div className="flex flex-wrap items-center gap-3">
            {/* Built from the roles the server knows, not a second hardcoded
                list. A role added in the form below appears here on the next
                load — which is the whole point of a custom role: one you can
                assign but never filter on is a role you cannot manage. */}
            <Select value={list.filters.staff_role || "all"} onValueChange={(v) => list.setFilter("staff_role", v)}>
              <SelectTrigger className="w-48" aria-label="Filter by role"><SelectValue /></SelectTrigger>
              <SelectContent searchPlaceholder="Search roles…" emptyText="No role matches">
                <SelectItem value="all">All roles</SelectItem>
                {roles.map((r) => (
                  <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={list.filters.status || "all"} onValueChange={(v) => list.setFilter("status", v)}>
              <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="inactive">Inactive</SelectItem>
              </SelectContent>
            </Select>
            <div className="relative w-56">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input className="pl-9" placeholder="Name, email, phone…"
                     value={list.search} onChange={(e) => list.setSearch(e.target.value)} />
            </div>
          </div>
        </div>

        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                <SortableHeader label="Name"        sortKey="name"        activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Role"        sortKey="role"        activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Hub"         sortKey="hub"         activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Phone"       sortKey="phone"       activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Email"       sortKey="email"       activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Designation" sortKey="designation" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Status"      sortKey="status"      activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <th className="py-3 px-4 w-20"></th>
              </tr>
            </thead>
            <tbody>
              {list.loading && Array.from({ length: 5 }).map((_, i) => (
                <tr key={i} className="border-b">
                  {Array.from({ length: 8 }).map((__, j) => (
                    <td key={j} className="py-3 px-4"><Skeleton className="h-4 w-20" /></td>
                  ))}
                </tr>
              ))}
              {!list.loading && list.rows.length === 0 && (
                <EmptyTableRow colSpan={8} message="No staff found" />
              )}
              {!list.loading && list.rows.map((e) => (
                <tr key={e.id} className={ROW_OPEN_CLASS}
                    {...rowOpenProps(() => navigate(`/employees/${e.id}`))}>
                  <td className="py-3 px-4">
                    <div data-list-cell="">
                      <ListAvatar name={e.name} id={e.id} />
                      <p><strong>{e.name}</strong><small>{dash(e.phone)}</small></p>
                    </div>
                  </td>
                  <td className="py-3 px-4 text-card-foreground">
                    {e.role_label ?? STAFF_ROLE_LABELS[e.staff_role] ?? humanise(e.staff_role)}
                  </td>
                  <td className="py-3 px-4">
                    {e.staff_role === "field_technician" && !e.hub_name ? (
                      <span className="text-destructive text-xs font-medium">No hub mapped</span>
                    ) : (
                      <span className="text-muted-foreground">{dash(e.hub_name)}</span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-card-foreground">{dash(e.phone)}</td>
                  <td className="py-3 px-4 text-muted-foreground">{dash(e.email)}</td>
                  <td className="py-3 px-4 text-muted-foreground">{dash(e.designation)}</td>
                  <td className="py-3 px-4">
                    <Badge className={cn("border capitalize", statusClass(e.status))}>
                      {humanise(e.status)}
                    </Badge>
                  </td>
                  {/* The menu is a write surface inside a row that opens a
                      record — it keeps its own clicks. */}
                  <td data-list-actions="" className="py-3 px-4" onClick={(ev) => ev.stopPropagation()}>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button type="button" aria-label={`Actions for ${e.name}`}><MoreVertical /></button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => navigate(`/employees/${e.id}`)}>
                          <Eye /> View staff
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => navigate(`/employees/${e.id}/edit`)}>
                          <Pencil /> Edit staff
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => void toggleStatus(e)}>
                          <Power /> {e.status === "active" ? "Make inactive" : "Make active"}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          className="text-destructive focus:text-destructive"
                          onSelect={() => setDeleting(e)}
                        >
                          <Trash2 /> Delete staff
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableX>

        {list.pagination && list.pagination.total_pages > 0 && (
          <div className="px-4 pb-4">
            <PaginationBar
              page={list.pagination.page}
              totalPages={list.pagination.total_pages}
              total={list.pagination.total}
              onPage={list.setPage}
              perPage={list.perPage}
              onPerPage={list.setPerPage}
              loading={list.loading}
              itemLabel="staff"
            />
          </div>
        )}
      </div>

      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        reportKey="list-employees"
        title="Staff"
        filename={`mptv-staff-${new Date().toISOString().slice(0, 10)}`}
        columns={exportColumns}
        rows={list.rows}
        fetchAll={list.fetchAll}
        totalRows={list.pagination?.total}
      />
    </RecordListPage>
  );
}

const EMPTY = {
  name: "",
  email: "",
  phone: "",
  designation: "",
  department: "",
  staff_role: "field_technician",
  hub_id: "",
  status: "active",
  // KYC and bank
  date_of_birth: "",
  date_of_joining: "",
  pan_no: "",
  aadhaar_no: "",
  epf_no: "",
  bank_account_no: "",
  bank_ifsc: "",
  bank_name: "",
  bank_account_name: "",
  address: "",
  blood_group: "",
  notes: "",
};

function EmployeeForm({ open, onOpenChange, item, onSuccess }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  item?: Employee | null;
  onSuccess: () => void;
}) {
  const [form, setForm]     = useState(EMPTY);
  const [hubs, setHubs]     = useState<Hub[]>([]);
  const [tools, setTools]   = useState<Machine[]>([]);
  /** A field technician may serve several hubs (migration 151); the first is primary. */
  const [hubIds, setHubIds] = useState<string[]>([]);
  const [toolIds, setToolIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const { roles, setRoles, loading: rolesLoading } = useStaffRoles();

  useEffect(() => {
    if (!open) return;
    void Promise.all([
      hubApi.list({ status: "active", per_page: "all" }),
      machineApi.list({ inventory_class: "asset", per_page: "all" }),
      machineMovementApi.outstanding(),
    ]).then(([hubRes, machineRes, movementRes]) => {
      setHubs(hubRes.data ?? []);
      setTools(machineRes.data ?? []);
      const held = (movementRes.data ?? [])
        .filter((movement) => movement.employee_id === item?.id)
        .map((movement) => String(movement.machine_id));
      setToolIds(held);
    }).catch(() => toast.error("Could not load the available technician tools"));
  }, [open, item?.id]);

  useEffect(() => {
    // Prefer the full hub set; fall back to the single primary for older rows.
    const ids = item?.hub_ids && item.hub_ids.length > 0
      ? item.hub_ids.map(String)
      : (item?.hub_id ? [String(item.hub_id)] : []);
    setHubIds(ids);
    setForm(item
      ? {
          name: item.name ?? "",
          email: item.email ?? "",
          phone: item.phone ?? "",
          designation: item.designation ?? "",
          department: item.department ?? "",
          staff_role: item.staff_role ?? "field_technician",
          hub_id: item.hub_id ? String(item.hub_id) : "",
          status: item.status ?? "active",
          date_of_birth: item.date_of_birth ?? "",
          date_of_joining: item.date_of_joining ?? "",
          pan_no: item.pan_no ?? "",
          aadhaar_no: item.aadhaar_no ?? "",
          epf_no: item.epf_no ?? "",
          bank_account_no: item.bank_account_no ?? "",
          bank_ifsc: item.bank_ifsc ?? "",
          bank_name: item.bank_name ?? "",
          bank_account_name: item.bank_account_name ?? "",
          address: item.address ?? "",
          blood_group: item.blood_group ?? "",
          notes: item.notes ?? "",
        }
      : EMPTY);
  }, [item, open]);

  const set = (k: keyof typeof EMPTY, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const toolOptions = tools
    .filter((machine) => machine.status === "in_stock" || toolIds.includes(String(machine.id)))
    .map((machine) => ({
      value: String(machine.id),
      label: `${machine.machine_id} · ${machine.item_type || machine.model || "Equipment"}`,
      keywords: [machine.serial_no, machine.make, machine.model].filter(Boolean).join(" "),
    }));

  /**
   * Equipment ownership is the machine movement ledger, not an employee column.
   * Updating the profile writes an out/in movement for each changed tool, so
   * the technician detail, inventory, and audit trail all keep one answer.
   */
  const syncTools = async (employeeId: number) => {
    const outstanding = await machineMovementApi.outstanding();
    const current = new Set(
      (outstanding.data ?? [])
        .filter((movement: MachineMovement) => movement.employee_id === employeeId)
        .map((movement: MachineMovement) => String(movement.machine_id)),
    );
    const wanted = new Set(toolIds);

    for (const machineId of current) {
      if (wanted.has(machineId)) continue;
      await machineMovementApi.create({
        machine_id: Number(machineId), employee_id: employeeId, direction: "in",
        purpose: "Returned during staff equipment reassignment",
      });
    }
    for (const machineId of wanted) {
      if (current.has(machineId)) continue;
      await machineMovementApi.create({
        machine_id: Number(machineId), employee_id: employeeId, direction: "out",
        purpose: "Assigned from staff profile",
      });
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim())  { toast.error("Name is required"); return; }
    // Phone, not email: a Field Technician usually has no email address, and it
    // is the phone they sign in with. Email is kept, but only validated if given.
    if (!form.phone.trim()) { toast.error("Phone is required — it is their login ID"); return; }
    if (!isValidPhone(form.phone)) { toast.error(PHONE_ERROR); return; }
    // The browser calls "abc@d" a valid email; the API does not. Guarded
    // here so the refusal arrives while the field is still in front of them.
    if (!isValidOptionalEmail(form.email)) { toast.error(EMAIL_ERROR); return; }
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      toast.error("Email is not valid"); return;
    }
    // §9.2 — a technician must be mapped to at least one hub.
    if (form.staff_role === "field_technician" && hubIds.length === 0) {
      toast.error("A Field Technician must be mapped to at least one Hub");
      return;
    }

    // Checked here as well as on the server so the message lands next to the
    // field the typist is still looking at.
    const aadhaar = form.aadhaar_no.replace(/\D+/g, "");
    if (aadhaar && aadhaar.length !== 12) { toast.error("Aadhaar number must be 12 digits"); return; }
    const pan = form.pan_no.trim().toUpperCase();
    if (pan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) { toast.error("PAN must look like ABCDE1234F"); return; }
    const ifsc = form.bank_ifsc.trim().toUpperCase();
    if (ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) { toast.error("IFSC must look like SBIN0001234"); return; }
    if (form.date_of_birth && form.date_of_birth > new Date().toISOString().slice(0, 10)) {
      toast.error("Date of birth cannot be in the future");
      return;
    }

    const payload = {
      name: form.name.trim(),
      email: form.email.trim(),
      phone: form.phone.trim(),
      designation: form.designation.trim(),
      department: form.department.trim(),
      staff_role: form.staff_role as Employee["staff_role"],
      // Only a field technician carries hubs; other roles need none. hub_ids is
      // authoritative (first = primary) and the server derives hub_id from it.
      hub_ids: form.staff_role === "field_technician" ? hubIds.map(Number) : [],
      status: form.status as Employee["status"],
      // "" is not a date; null is how the API spells "not recorded".
      date_of_birth: form.date_of_birth || null,
      date_of_joining: form.date_of_joining || null,
      pan_no: form.pan_no.trim().toUpperCase(),
      aadhaar_no: form.aadhaar_no.replace(/\D+/g, ""),
      epf_no: form.epf_no.trim(),
      bank_account_no: form.bank_account_no.replace(/\s+/g, ""),
      bank_ifsc: form.bank_ifsc.trim().toUpperCase(),
      bank_name: form.bank_name.trim(),
      bank_account_name: form.bank_account_name.trim(),
      address: form.address.trim(),
      blood_group: form.blood_group.trim(),
      notes: form.notes.trim(),
    };

    setSaving(true);
    try {
      const saved = item
        ? await employeeApi.update(item.id, payload)
        : await employeeApi.create(payload);
      const employeeId = saved.data?.id ?? item?.id;
      if (form.staff_role === "field_technician" && employeeId) {
        try {
          await syncTools(employeeId);
        } catch (toolError) {
          toast.error(toolError instanceof Error
            ? `Staff saved, but equipment assignment failed: ${toolError.message}`
            : "Staff saved, but equipment assignment failed");
          return;
        }
      }
      toast.success(item ? "Staff updated" : "Staff added");
      onSuccess();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  return (
      <form onSubmit={handleSubmit} className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label htmlFor="emp-name">Name</Label>
            <Input id="emp-name" value={form.name} onChange={(e) => set("name", e.target.value)} />
          </div>

          {/* Phone first: it is the login ID and the required one. */}
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="emp-phone">Phone</Label>
              <PhoneField id="emp-phone" value={form.phone} onChange={(v) => set("phone", v)} />
              <p className="text-xs text-muted-foreground">They sign in with this number.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="emp-email">Email <span className="text-muted-foreground font-normal">(optional)</span></Label>
              <EmailField id="emp-email" value={form.email} onChange={(v) => set("email", v)} />
              <p className="text-xs text-muted-foreground">Most field staff have none — leave it blank.</p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            {/* Six fixed roles used to be the whole vocabulary, here and in
                the server's validation. The desk needed a seventh, so the list
                is now the server's and this box can add to it — see
                RoleCombobox for why adding a role is not the same kind of act
                as adding a customer type. */}
            <div className="space-y-1.5">
              <Label htmlFor="emp-role">Role</Label>
              <RoleCombobox
                id="emp-role"
                value={form.staff_role}
                onChange={(v) => set("staff_role", v)}
                roles={roles}
                onRolesChange={setRoles}
                loading={rolesLoading}
              />
            </div>
            {/* Only a field technician is mapped to hubs — and now to as many as
                they cover. Other roles need no hub, so the field is hidden. */}
            {form.staff_role === "field_technician" && (
              <div className="space-y-1.5">
                <Label>Hubs<span className="text-destructive"> *</span></Label>
                <SearchableMultiSelect
                  values={hubIds}
                  onValuesChange={setHubIds}
                  options={hubs.map((h) => ({ value: String(h.id), label: `${h.name} · ${h.area}`, keywords: h.hub_code }))}
                  placeholder="Select one or more hubs"
                  searchPlaceholder="Hub name, area or code…"
                  emptyText="No hub matches that"
                />
              </div>
            )}
          </div>

          {form.staff_role === "field_technician" && (
            <p className="text-xs text-muted-foreground -mt-2">
              Tickets are assigned by hub. A technician can serve several — the first
              chosen is their primary hub.
            </p>
          )}

          {form.staff_role === "field_technician" && (
            <section className="space-y-1.5 border-t pt-4">
              <Label>Tools and machines</Label>
              <SearchableMultiSelect
                values={toolIds}
                onValuesChange={setToolIds}
                options={toolOptions}
                placeholder="Assign OTDR, power meter, cleaver…"
                searchPlaceholder="Tool code, serial, make or model…"
                emptyText="No available tools match"
              />
              <p className="text-xs text-muted-foreground">
                Saving records each change in the equipment movement ledger. Only tools currently in stock or already held by this technician are offered.
              </p>
            </section>
          )}

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="emp-desig">Designation</Label>
              <Input id="emp-desig" value={form.designation} onChange={(e) => set("designation", e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="emp-dept">Department</Label>
              <Input id="emp-dept" value={form.department} onChange={(e) => set("department", e.target.value)} />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>Status</Label>
              <Select value={form.status} onValueChange={(v) => set("status", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="inactive">Inactive</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* ── Personal and statutory ────────────────────────────────────── */}
          <section className="space-y-3 border-t pt-4">
            <h3 className="text-sm font-semibold text-foreground">Personal and statutory</h3>
            <p className="text-xs text-muted-foreground">
              All optional. These arrive weeks after somebody starts, and an
              employee who cannot be saved without a PAN just gets entered with
              a made-up one.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="emp-dob">Date of birth</Label>
                <Input id="emp-dob" type="date" value={form.date_of_birth}
                       onChange={(e) => set("date_of_birth", e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="emp-doj">Date of joining</Label>
                <Input id="emp-doj" type="date" value={form.date_of_joining}
                       onChange={(e) => set("date_of_joining", e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="emp-pan">PAN</Label>
                <Input id="emp-pan" value={form.pan_no} placeholder="ABCDE1234F"
                       onChange={(e) => set("pan_no", e.target.value.toUpperCase())} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="emp-aadhaar">Aadhaar</Label>
                <Input id="emp-aadhaar" inputMode="numeric" value={form.aadhaar_no}
                       onChange={(e) => set("aadhaar_no", e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="emp-epf">EPF number</Label>
                <Input id="emp-epf" value={form.epf_no}
                       onChange={(e) => set("epf_no", e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="emp-blood">Blood group</Label>
                <Input id="emp-blood" value={form.blood_group} placeholder="O+"
                       onChange={(e) => set("blood_group", e.target.value)} />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="emp-address">Address</Label>
              <Textarea id="emp-address" rows={2} value={form.address}
                        onChange={(e) => set("address", e.target.value)} />
            </div>
          </section>

          {/* ── Bank ─────────────────────────────────────────────────────── */}
          <section className="space-y-3 border-t pt-4">
            <h3 className="text-sm font-semibold text-foreground">Bank account</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="emp-bank-acc">Account number</Label>
                <Input id="emp-bank-acc" value={form.bank_account_no}
                       onChange={(e) => set("bank_account_no", e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="emp-ifsc">IFSC</Label>
                <Input id="emp-ifsc" value={form.bank_ifsc} placeholder="SBIN0001234"
                       onChange={(e) => set("bank_ifsc", e.target.value.toUpperCase())} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="emp-bank-name">Bank</Label>
                <Input id="emp-bank-name" value={form.bank_name}
                       onChange={(e) => set("bank_name", e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="emp-bank-holder">Account holder name</Label>
                <Input id="emp-bank-holder" value={form.bank_account_name}
                       onChange={(e) => set("bank_account_name", e.target.value)} />
                <p className="text-xs text-muted-foreground">
                  Only if it differs from the name above — a transfer fails on
                  the mismatch.
                </p>
              </div>
            </div>
          </section>

          <div className="space-y-1.5">
            <Label htmlFor="emp-notes">Notes</Label>
            <Textarea id="emp-notes" rows={2} value={form.notes} onChange={(e) => set("notes", e.target.value)} />
          </div>

          {/* Left, unpinned, no rule above — the shape every form page uses. */}
          <div className="flex items-center justify-start gap-2 pt-4">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : "Save"}
            </Button>
          </div>
      </form>
  );
}

/** A new staff member is a full task, not a popup over the employee register. */
/**
 * Create AND edit, both as a full page.
 *
 * Editing used to open a dialog over the list while creating opened a page, so
 * the same eighteen fields looked like two different features depending on how
 * you got to them. The dialog is gone; this route serves both, and the only
 * difference is whether it loads a record first.
 */
export function EmployeeFormPage() {
  const navigate = useNavigate();
  const { id } = useParams();
  const isEdit = !!id;
  const [item, setItem] = useState<Employee | null>(null);
  const [loading, setLoading] = useState(isEdit);

  useEffect(() => {
    if (!id) { setItem(null); setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    employeeApi.get(id)
      .then((res) => { if (!cancelled) setItem(res.data ?? null); })
      .catch((err) => {
        if (!cancelled) toast.error(err instanceof Error ? err.message : "Could not load this staff member");
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [id]);

  const back = () => navigate(isEdit && id ? `/employees/${id}` : "/employees", { replace: true });

  return (
    <FormPage
      title={isEdit ? `Edit ${item?.name || "Staff Member"}` : "New Staff Member"}
      description={isEdit
        ? "Changes apply everywhere this staff member appears, including tickets already assigned."
        : "Create the staff record, role, hub coverage and optional statutory details."}
      backLabel={isEdit ? "Staff member" : "Staff"}
      onBack={back}
      headerIcon={
        <span
          className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"
          aria-hidden="true"
        >
          <UserRound className="h-6 w-6" />
        </span>
      }
      actions={
        <Button type="button" variant="outline" onClick={() => navigate("/employees", { replace: true })}>
          <List className="h-4 w-4" /> View Staff
        </Button>
      }
    >
      {loading ? (
        <div className="space-y-5" aria-label="Loading staff member">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="grid gap-4 sm:grid-cols-2">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ))}
        </div>
      ) : (
        <EmployeeForm
          // Remounts when the record arrives, so the seeding effect runs
          // against a form that has not already been filled from EMPTY.
          key={item?.id ?? "new"}
          open
          item={item}
          onOpenChange={(open) => { if (!open) back(); }}
          onSuccess={back}
        />
      )}
    </FormPage>
  );
}
