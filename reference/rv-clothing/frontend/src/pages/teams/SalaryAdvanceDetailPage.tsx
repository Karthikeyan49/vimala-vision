import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { AdvanceDrawer } from "./Payroll";

export default function SalaryAdvanceDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/teams/payroll?tab=advances" backLabel="Salary advances" code="TM-07">
      <AdvanceDrawer key={id} id={id} onClose={() => navigate("/teams/payroll?tab=advances")} onChanged={() => undefined} />
    </RecordRoute>
  );
}
