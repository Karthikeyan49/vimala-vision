import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { TaskDrawer } from "./Tasks";
import type { StaffOption } from "./shared";

export default function TaskDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  const { user, can } = useAuth();
  const staff = useFetch<StaffOption[]>("/tasks/people");
  const me = (staff.data ?? []).find((s) => s.user_id === user?.user_id);
  return (
    <RecordRoute backTo="/teams/tasks" backLabel="My work & tasks" code="TM-08">
      <TaskDrawer key={id} taskId={id} onClose={() => navigate("/teams/tasks")} onOpenTask={(id) => navigate(`/teams/tasks/${id}`)} canManage={can("tasks.manage")} myStaffId={me?.id ?? null} myUserId={user?.user_id ?? null} isOwner={user?.role === "owner"} onChanged={() => undefined}
        onEdit={(t) => navigate(`/teams/tasks/${t.id}/edit`)}
        onAddSubtask={(t) => navigate(`/teams/tasks/new?parent=${t.id}`, { state: { parent: { id: t.id, task_no: t.task_no, title: t.title, department: t.department, head_staff_id: t.head_staff_id } } })}
        onRaiseRequest={(t) => navigate(`/teams/tasks/requests/new?task=${t.id}`, { state: { taskLabel: `${t.task_no} · ${t.title}` } })} />
    </RecordRoute>
  );
}
