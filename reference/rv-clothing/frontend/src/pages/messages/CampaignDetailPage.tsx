import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { CampaignDrawer } from "./Campaigns";

export default function CampaignDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/teams/campaigns" backLabel="Campaigns & Consent" code="TM-11">
      <CampaignDrawer key={id} id={id} onClose={() => navigate("/teams/campaigns")} onChanged={() => undefined} onEdit={(c) => navigate(`/teams/campaigns/${c.id}/edit`)} />
    </RecordRoute>
  );
}
