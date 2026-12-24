import RecordEditPage from "../RecordEditPage";
import { api } from "@/lib/api/admin";
import { WorkRequestDialog } from "./Tasks";

export default function WorkRequestEditPage() {
  return <RecordEditPage base="/teams/tasks/requests" code="TM-08" permission={["tasks.do", "tasks.manage"]}
    title={(r) => r.request_no} locked={(r) => r.can_edit ? null : "Only the requester or a task manager edits a pending request. Cancel and raise a corrected request after a decision."}
    load={async (id) => (await api.get<Record<string, any>>(`/work-requests/${id}`)).data}>
    {({ form, onClose, onDone }) => <WorkRequestDialog initial={form} onOpenChange={(o) => !o && onClose()} taskId={form.task_id} taskLabel={form.task_no ?? null} onSaved={onDone} />}
  </RecordEditPage>;
}
