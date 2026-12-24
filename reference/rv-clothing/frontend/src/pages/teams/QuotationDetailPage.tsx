import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { QuotationDrawer } from "./Leads";

export default function QuotationDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/teams/leads?tab=quotations" backLabel="Quotations" code="TM-03">
      <QuotationDrawer key={id} id={id} onClose={() => navigate("/teams/leads?tab=quotations")} onChanged={() => undefined} onEdit={(q) => navigate(`/teams/leads/quotations/${q.id}/edit`)} onOpenOpp={(id) => navigate(`/teams/leads/opportunities/${id}`)} />
    </RecordRoute>
  );
}
