import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { StudentDrawer } from "./Students";

/** MD-07 — one student / retail customer on a page of its own (/sales/students/:id). */
export default function StudentDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  return (
    <RecordRoute backTo="/sales/customers?view=people" backLabel="Customers · Students & people" code="MD-07">
      <StudentDrawer
        id={id}
        onClose={() => navigate("/sales/customers?view=people")}
        onEdit={(s) => navigate(`/sales/students/${s.id}/edit`)}
        onChanged={() => undefined}
      />
    </RecordRoute>
  );
}
