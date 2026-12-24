import RecordEditPage from "../RecordEditPage";
import { api } from "@/lib/api/admin";
import { useFetch } from "@/hooks/useRecord";
import { NewMeetingDialog } from "./TeamReports";
import type { MeetingDetail, StaffOption } from "./shared";

export default function MeetingEditPage() {
  const staff = useFetch<StaffOption[]>("/tasks/people");
  return <RecordEditPage base="/teams/reports/meetings" code="TM-09" permission={["tasks.do", "tasks.manage"]}
    title={(r) => r.meeting_no} locked={(r) => r.can_edit ? null : "Only the chair, author or a task manager edits an open meeting. Closed meetings are kept as evidence; correct a decision through its task."}
    load={async (id) => (await api.get<MeetingDetail>(`/meetings/${id}`)).data}>
    {({ form, onClose, onDone }) => <NewMeetingDialog open onOpenChange={(o) => !o && onClose()} initial={form as MeetingDetail} staff={staff.data ?? []} defaultChairId={form.chair_staff_id} onCreated={onDone} />}
  </RecordEditPage>;
}
