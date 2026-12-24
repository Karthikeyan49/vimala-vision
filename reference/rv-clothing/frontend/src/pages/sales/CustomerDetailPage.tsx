import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { CustomerDrawer } from "./Customers";

/** SL-05 — one customer on a page of its own (/sales/customers/:id). */
export default function CustomerDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  return (
    <RecordRoute backTo="/sales/customers" backLabel="Customers" code="SL-05">
      <CustomerDrawer
        id={id}
        onClose={() => navigate("/sales/customers")}
        onEdit={(cid) => navigate(`/sales/customers/${cid}/edit`)}
        onDeleted={() => navigate("/sales/customers", { replace: true })}
      />
    </RecordRoute>
  );
}
