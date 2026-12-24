import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { DeskDrawer } from "./Collections";

/** SL-12 — one collection desk order on a page of its own (/sales/collections/:id). */
export default function CollectionDetailPage() {
  const params = useParams();
  const [searchParams] = useSearchParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const locParam = Number(searchParams.get("loc"));
  const loc = locParam > 0 ? locParam : null;
  const navigate = useNavigate();
  const back = loc ? `/sales/dispatch?view=collections&location_id=${loc}` : "/sales/dispatch?view=collections";
  return (
    <RecordRoute backTo={back} backLabel="Dispatch & Collections · Collection desk" code="SL-12">
      <DeskDrawer id={id} loc={loc} onClose={() => navigate(back)} onChanged={() => undefined} />
    </RecordRoute>
  );
}
