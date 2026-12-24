import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { DnDrawer } from "./PurchaseReturns";

/** PU-05 — one vendor debit note on a page of its own (/purchase/returns/debit-notes/:id). */
export default function DebitNoteDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  return (
    <RecordRoute backTo="/purchase/returns?tab=debit_notes" backLabel="Debit Notes" code="PU-05">
      <DnDrawer id={id} onClose={() => navigate("/purchase/returns?tab=debit_notes")} onChanged={() => undefined} />
    </RecordRoute>
  );
}
