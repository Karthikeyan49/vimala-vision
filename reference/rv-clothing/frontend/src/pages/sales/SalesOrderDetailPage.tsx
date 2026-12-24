import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { SoDrawer } from "./SalesOrders";

/** SL-01 — one sales order on a page of its own (/sales/orders/:id). */
export default function SalesOrderDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  return (
    <RecordRoute backTo="/sales/orders" backLabel="Sales Orders" code="SL-01">
      <SoDrawer
        id={id}
        onClose={() => navigate("/sales/orders")}
        onChanged={() => undefined}
        onEdit={(so) => navigate(`/sales/orders/${so.id}/edit`)}
      />
    </RecordRoute>
  );
}
