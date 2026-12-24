import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { ReportDrawer } from "./TeamReports";
import type { StaffOption } from "./shared";

export default function HeadReportDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  const { user, can } = useAuth();
  const staff = useFetch<StaffOption[]>("/tasks/people");
  const me = (staff.data ?? []).find((s) => s.user_id === user?.user_id);
  return (
    <RecordRoute backTo="/teams/reports" backLabel="Head reports & meetings" code="TM-09">
      <ReportDrawer key={id} reportId={id} onClose={() => navigate("/teams/reports")} myStaffId={me?.id ?? null} canReview={can("tasks.manage") || user?.role === "owner"} onChanged={() => undefined} />
    </RecordRoute>
  );
}
