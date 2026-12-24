import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { RecordView } from "./Measurements";

/** SL-09 — one measurement record on a page of its own (/sales/measurements/:id). */
export default function MeasurementDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  return (
    <RecordRoute backTo="/sales/measurements" backLabel="Measurements" code="SL-09">
      <RecordView
        id={id}
        onClose={() => navigate("/sales/measurements")}
        onChanged={() => undefined}
        onMeasure={(cid) => navigate(`/sales/measurements/new?customer=${cid}`)}
      />
    </RecordRoute>
  );
}
