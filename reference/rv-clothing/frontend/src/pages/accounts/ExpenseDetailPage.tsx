import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { ExpenseDrawer } from "./Expenses";

export default function ExpenseDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/accounts/expenses" backLabel="Expenses" code="AC-06">
      <ExpenseDrawer id={id} onClose={() => navigate("/accounts/expenses")} />
    </RecordRoute>
  );
}
