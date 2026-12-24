import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { OpportunityDrawer } from "./SeasonOpportunities";

export default function SeasonOpportunityDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/teams/leads?tab=seasons" backLabel="Season Pipeline" code="TM-03">
      <OpportunityDrawer key={id} id={id} onClose={() => navigate("/teams/leads?tab=seasons")} onChanged={() => undefined}
        onSelectOpp={(id) => navigate(`/teams/leads/opportunities/${id}`)}
        onOpenLead={(id) => navigate(`/teams/leads/${id}`)} onOpenQuote={(id) => navigate(`/teams/leads/quotations/${id}`)}
        onNewQuote={(o) => navigate("/teams/leads/quotations/new", { state: { prefillLead: { id: o.lead_id, name: o.lead_name, party_id: o.party_id, party_name: o.party_name, school_id: o.school_id, org_type: o.org_type, current_opportunity_id: o.id, current_opp_no: `${o.opp_no} · ${o.lead_name}`, current_opp_season: o.season } } })}
        onNewSeason={(o) => navigate("/teams/leads/opportunities/new", { state: { prefill: { lead: { id: o.lead_id, name: o.lead_name, est_value: o.expected_value, est_qty: o.expected_qty, owner_user_id: o.owner_user_id, location_id: o.location_id } } } })} />
    </RecordRoute>
  );
}
