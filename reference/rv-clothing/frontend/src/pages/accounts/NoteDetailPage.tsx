import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { CustomerNoteDrawer } from "./Notes";

export default function NoteDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/accounts/notes" backLabel="Credit & Debit Notes" code="AC-08">
      <CustomerNoteDrawer id={id} onClose={() => navigate("/accounts/notes")} />
    </RecordRoute>
  );
}
