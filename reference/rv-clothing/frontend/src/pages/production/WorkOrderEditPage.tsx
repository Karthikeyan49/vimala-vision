import RecordEditPage from "../RecordEditPage";
import { api } from "@/lib/api/admin";
import { workCardEditState } from "@/pages/jobwork/jobwork";
import { WoForm, blankWo } from "./WorkOrders";

export default function WorkOrderEditPage() {
  return (
    <RecordEditPage
      base="/production/work-orders"
      code="PR-02"
      permission="production.manage"
      title={(r) => r.wo_no}
      locked={(r) => {
        const edit = workCardEditState({ status: r.status, edit_mode: r.edit_mode, edit_reason: r.edit_reason });
        return edit.mode === "none" ? (edit.reason ?? "This work card cannot be edited.") : null;
      }}
      load={async (id) => {
        const r = (await api.get<Record<string, any>>(`/work-orders/${id}`)).data;
        return {
          ...blankWo(null),
          ...r,
          output_name: r.style_name ?? r.output_name,
          pattern_id: r.pattern_id ?? null,
          pattern_name: r.pattern_name ?? null,
          assigned_staff_id: r.assigned_staff_id ?? null,
          department: r.department ?? "",
          expected_return_date: r.expected_return_date ?? r.due_date,
          reserve_on_release: false,
          buffer_days: String(r.buffer_days ?? 7),
          job_rate: r.job_rate == null ? "" : String(r.job_rate),
          metres_per_pc: Number(r.metres_per_pc) > 0 ? String(r.metres_per_pc) : "",
          instructions: r.instructions ?? "",
          lines_detail: r.lines ?? [],
          lines: Object.fromEntries((r.lines ?? []).map((l: Record<string, any>) => [l.variant_id, String(l.planned_qty)])),
        };
      }}
    >
      {({ form, setForm, onDone }) => <WoForm form={form} setForm={setForm} onDone={onDone} />}
    </RecordEditPage>
  );
}
