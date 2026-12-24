import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { SetDrawer } from "./Sets";

/** MD-06 — one set or package on a page of its own (/sales/sets/:id). */
export default function SetDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  return (
    <RecordRoute backTo="/sales/prices?tab=sets" backLabel="Pricing · Sets & packages" code="MD-06">
      <SetDrawer
        id={id}
        onClose={() => navigate("/sales/prices?tab=sets")}
        onChanged={() => undefined}
        onEdit={(s) => navigate(`/sales/sets/${s.id}/edit`)}
      />
    </RecordRoute>
  );
}
