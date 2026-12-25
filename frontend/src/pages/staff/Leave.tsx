import { useState } from "react";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { Screen, TabbedList } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { RecordPicker } from "@/components/erp/Pickers";
import { Field } from "@/components/list/Field";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { ListTabs } from "@/components/list/ListTabs";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { askReason, confirmAction } from "@/lib/confirm";
import { emptyLeave, LEAVE_STATUS, leaveDates, LeaveFields, leaveWord, type Leave } from "@/pages/phone/PhoneLeave";

const fetchLeave = listFetcher<Leave, { counts: Record<string, number> }>("/admin/leave");
export default function LeavePage() {
  const { canEdit } = useAuth(); const edit = canEdit("hr_leave"); const list = useServerList(fetchLeave, { defaultSort: "number", defaultDir: "desc", filterKeys: ["status", "employee_id"], tabKeys: ["status"], defaultFilters: { status: "pending" }, byService: false }); const [add, setAdd] = useState(false); const n = (k: string) => list.summary?.counts[k] ?? 0;
  const decide = async (l: Leave, status: "approved" | "rejected" | "cancelled") => {
    let note = "";
    if (status === "approved") { if (!(await confirmAction({ title: `Approve leave for ${l.staff}?`, body: `${leaveDates(l)}: ${l.reason}`, confirmLabel: "Approve" }))) return; }
    else { const why = await askReason({ title: status === "rejected" ? `Refuse leave for ${l.staff}?` : `Cancel leave of ${l.staff}?`, body: `${leaveDates(l)}: ${l.reason}`, submit: status === "rejected" ? "Refuse" : "Cancel leave", destructive: true }); if (!why) return; note = why; }
    try { const r = await api.post(`/admin/leave/${l.id}/decide`, { status, note }); toast.success(r.message); list.reload(); } catch (e) { toast.error(errorMessage(e)); }
  };
  return (
    <Screen code="ST-04" title="Leave" description="Staff ask on their phone. Somebody else approves. An approved day is not counted as missing." actions={<>{edit && <Button onClick={() => setAdd(true)}><Plus className="h-4 w-4" /> Add leave</Button>}<ListExport list={list} spec={{ key: "leave", title: "Leave", columns: [["name", "Name", (l) => l.staff], ["dates", "Dates", leaveDates], ["long", "How long", leaveWord], ["reason", "Reason", (l) => l.reason], ["status", "Status", (l) => LEAVE_STATUS[l.status].word], ["by", "Decided by", (l) => l.decider]] }} /></>}>
      <TabbedList>
        <ListTabs ariaLabel="Leave" value={list.filters.status} onValueChange={(v) => list.setFilter("status", v)} tabs={[{ value: "pending", label: "Waiting", count: n("pending") }, { value: "approved", label: "Approved", count: n("approved") }, { value: "rejected", label: "Refused", count: n("rejected") }, { value: "all", label: "All" }]} />
        <ListShell list={list} searchPlaceholder="Name or reason…" itemLabel="entries" empty={list.filters.status === "pending" ? "Nobody is waiting for an answer" : "No leave here"} rowLabel={(l) => l.staff ?? ""} mainFilter={<RecordPicker kind="staff" aria-label="Staff" value={list.filters.employee_id} clearLabel="All staff" onChange={(o) => list.setFilter("employee_id", String(o?.value ?? ""))} />}
          columns={[{ key: "staff", label: "Name", sortKey: "staff", render: (l) => <span className="font-medium text-foreground">{l.staff}</span> }, { key: "dates", label: "Dates", sortKey: "from", render: leaveDates }, { key: "long", label: "How long", render: leaveWord }, { key: "reason", label: "Reason", render: (l) => <>{l.reason}{l.decided_note && <small className="block text-xs text-muted-foreground">{l.decided_note}</small>}</> }, { key: "status", label: "Status", render: (l) => <StatusBadge value={l.status} label={LEAVE_STATUS[l.status].word} /> },
            ...(edit ? [{ key: "do", label: "", render: (l: Leave) => (l.mine ? null : l.status === "pending" ? <span className="flex gap-2"><Button size="sm" onClick={() => void decide(l, "approved")}>Approve</Button><Button size="sm" variant="outline" onClick={() => void decide(l, "rejected")}>Refuse</Button></span> : l.status === "approved" ? <Button size="sm" variant="ghost" onClick={() => void decide(l, "cancelled")}>Cancel</Button> : null) }] : [])]} />
      </TabbedList>
      {add && <AddDialog onClose={() => setAdd(false)} onSaved={() => { setAdd(false); list.reload(); }} />}
    </Screen>
  );
}

function AddDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [staff, setStaff] = useState<number | null>(null); const [form, setForm] = useState(emptyLeave); const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Add leave" description="Approved at once" submitLabel="Save leave" size="md" disabled={!staff} onFieldErrors={setErrors} onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = await api.post("/admin/leave", { ...form, employee_id: staff }, { idempotencyKey }); onSaved(); return r; }}>
      <Field label="Staff" required error={errors.employee_id}><RecordPicker kind="staff" value={staff} onChange={(o) => setStaff(o ? Number(o.value) : null)} /></Field><LeaveFields form={form} set={(p) => setForm((f) => ({ ...f, ...p }))} errors={errors} />
    </FormDialog>
  );
}
