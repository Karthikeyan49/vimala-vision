import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { RunDrawer } from "./Payroll";

export default function PayrollRunDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/teams/payroll" backLabel="Payroll" code="TM-07">
      <RunDrawer key={id} id={id} onClose={() => navigate("/teams/payroll")} onChanged={() => undefined} />
    </RecordRoute>
  );
}
