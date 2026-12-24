import RecordEditPage from "../RecordEditPage";
import { useLocation } from "react-router-dom";
import { api } from "@/lib/api/admin";
import { useAuth } from "@/contexts/AuthContext";
import { RequestDialog, type LeaveRequest } from "./Leave";

export default function LeaveEditPage() {
  const { can } = useAuth();
  const base = useLocation().pathname.startsWith("/staff-app/") ? "/staff-app/leave" : "/teams/leave";
  return <RecordEditPage base={base} code="TM-06" permission={["leave.request", "leave.approve", "attendance.manage"]}
    title={(r) => r.req_no} locked={(r) => r.can_edit ? null : "Only a pending request is edited by the requester or a leave manager. Cancel approved future leave or correct Attendance after leave starts."}
    load={async (id) => (await api.get<LeaveRequest>(`/leave/requests/${id}`)).data}>
    {({ form, onClose, onDone }) => <RequestDialog initial={form as LeaveRequest} self={!can(["leave.approve", "attendance.manage"])} onClose={onClose} onDone={onDone} />}
  </RecordEditPage>;
}
