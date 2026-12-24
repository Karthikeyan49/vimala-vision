import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { ShiftDrawer } from "./Shifts";

/** SL-07 — one POS shift on a page of its own (/sales/shifts/:id). */
export default function ShiftDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  return (
    <RecordRoute backTo="/sales/shifts" backLabel="Counter & Cash" code="SL-07">
      <ShiftDrawer id={id} onClose={() => navigate("/sales/shifts")} onChanged={() => undefined} />
    </RecordRoute>
  );
}
