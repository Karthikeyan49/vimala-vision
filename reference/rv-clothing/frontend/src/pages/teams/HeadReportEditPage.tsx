import RecordEditPage from "../RecordEditPage";
import { api } from "@/lib/api/admin";
import { NewReportDialog } from "./TeamReports";
import type { TeamReportDetail } from "./shared";

export default function HeadReportEditPage() {
  return <RecordEditPage base="/teams/reports/head" code="TM-09" permission={["tasks.do", "tasks.manage"]}
    title={(r) => r.report_no} locked={(r) => !r.can_edit ? "Only the head or a task manager can edit a draft report. Submitted reports are kept for review." : null}
    load={async (id) => (await api.get<TeamReportDetail>(`/team-reports/${id}`)).data}>
    {({ form, onClose, onDone }) => <NewReportDialog open onOpenChange={(o) => !o && onClose()} initial={form as TeamReportDetail} defaultDepartment={form.department} onCreated={onDone} />}
  </RecordEditPage>;
}
