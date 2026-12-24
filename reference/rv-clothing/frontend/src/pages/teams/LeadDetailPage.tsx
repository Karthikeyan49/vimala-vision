import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { LeadDrawer, LostLeadDialog, ConvertLeadDialog, type LeadV2 } from "./Leads";

export default function LeadDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  const [lost, setLost] = useState<LeadV2 | null>(null);
  const [convert, setConvert] = useState<LeadV2 | null>(null);
  const [version, setVersion] = useState(0);
  const saved = () => { setLost(null); setConvert(null); setVersion((v) => v + 1); };
  return (
    <RecordRoute backTo="/teams/leads" backLabel="Leads & Quotations" code="TM-03">
      <LeadDrawer key={`${id}-${version}`} id={id} onClose={() => navigate("/teams/leads")} onChanged={() => undefined}
        onEdit={(l) => navigate(`/teams/leads/${l.id}/edit`)}
        onNewQuote={(l) => navigate("/teams/leads/quotations/new", { state: { prefillLead: l } })}
        onOpenQuote={(id) => navigate(`/teams/leads/quotations/${id}`)} onOpenOpp={(id) => navigate(`/teams/leads/opportunities/${id}`)}
        onNewSeason={(l) => navigate("/teams/leads/opportunities/new", { state: { prefill: { lead: l } } })}
        onLost={setLost} onConvert={setConvert} />
      {lost && <LostLeadDialog lead={lost} onClose={() => setLost(null)} onSaved={saved} />}
      {convert && <ConvertLeadDialog lead={convert} onClose={() => setConvert(null)} onSaved={saved} />}
    </RecordRoute>
  );
}
