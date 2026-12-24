import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { PartyStatementDrawer } from "./Statements";

export default function StatementDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/accounts/statements" backLabel="Party Statements" code="AC-05">
      <PartyStatementDrawer id={id} onClose={() => navigate("/accounts/statements")} />
    </RecordRoute>
  );
}
