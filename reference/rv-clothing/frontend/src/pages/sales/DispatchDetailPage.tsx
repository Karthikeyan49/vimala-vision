import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { DispatchDrawer } from "./Dispatch";

/** SL-03 — one dispatch / school delivery on a page of its own (/sales/dispatch/:id). */
export default function DispatchDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  return (
    <RecordRoute backTo="/sales/dispatch" backLabel="Dispatch & Collections" code="SL-03">
      <DispatchDrawer id={id} onClose={() => navigate("/sales/dispatch")} onChanged={() => undefined} />
    </RecordRoute>
  );
}
