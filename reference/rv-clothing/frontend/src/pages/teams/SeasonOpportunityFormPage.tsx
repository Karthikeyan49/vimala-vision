import { useEffect, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useRecord } from "@/hooks/useRecord";
import { setTabTitle } from "@/lib/workspaceTabs";
import { EditOppDialog, OppFormDialog, type OppPrefill } from "./SeasonOpportunities";
import type { OpportunityDetail } from "./crmHelpers";

const BACK_TO = "/teams/leads?tab=seasons";

/** TM-03 — New season opportunity (/teams/leads/opportunities/new) and edit (/teams/leads/opportunities/:id/edit). */
export default function SeasonOpportunityFormPage() {
  const params = useParams();
  const editId = Number(params.id) > 0 ? Number(params.id) : null;
  const location = useLocation();
  const nav = useFormRouteNav(BACK_TO);
  const { data: opp, loading, error } = useRecord<OpportunityDetail>("/opportunities", editId);
  const [dirty, setDirty] = useState(false);

  const st = location.state as { prefill?: OppPrefill } | OppPrefill | null;
  const prefill: OppPrefill = st && "prefill" in st && st.prefill ? st.prefill : (st as OppPrefill | null) ?? {};

  useEffect(() => {
    if (opp?.opp_no) setTabTitle(location.pathname, `Edit ${opp.opp_no}`);
  }, [location.pathname, opp?.opp_no]);

  if (editId && !opp) {
    return error
      ? <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground">{loading && <Loader2 className="h-4 w-4 animate-spin" />} Loading opportunity…</p>;
  }

  return (
    <FormRoute backTo={BACK_TO} backLabel="Season Pipeline" code="TM-03" dirty={dirty}>
      {editId ? (
        <EditOppDialog
          opp={opp!}
          onClose={() => nav.close()}
          onSaved={(id) => nav.saved(id)}
          onDirtyChange={setDirty}
        />
      ) : (
        <OppFormDialog
          prefill={prefill}
          onClose={() => nav.close()}
          onSaved={(created) => nav.saved(created?.id)}
          onDirtyChange={setDirty}
        />
      )}
    </FormRoute>
  );
}
