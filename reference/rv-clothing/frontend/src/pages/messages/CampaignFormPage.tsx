import { useEffect, useRef, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useRecord } from "@/hooks/useRecord";
import { setTabTitle } from "@/lib/workspaceTabs";
import {
  blankCampaignForm,
  CampaignFormDialog,
  campaignToForm,
  type CampaignForm,
} from "./Campaigns";
import type { CampaignDetail } from "../teams/crmHelpers";

const BACK_TO = "/teams/campaigns";

function CampaignFormBody({ initial, editId }: { initial: CampaignForm; editId: number | null }) {
  const nav = useFormRouteNav(BACK_TO);
  const [form, setForm] = useState<CampaignForm>(() => initial);
  const start = useRef<string>(JSON.stringify(initial));

  return (
    <FormRoute
      backTo={BACK_TO}
      backLabel="Campaigns & Consent"
      code="TM-11"
      dirty={JSON.stringify(form) !== start.current}
    >
      <CampaignFormDialog
        form={form}
        setForm={(f) => (f ? setForm(f) : nav.close())}
        onSaved={(saved) => nav.saved(saved?.id ?? editId ?? undefined)}
      />
    </FormRoute>
  );
}

/** TM-11 — New campaign (/teams/campaigns/new) and edit (/teams/campaigns/:id/edit). */
export default function CampaignFormPage() {
  const params = useParams();
  const editId = Number(params.id) > 0 ? Number(params.id) : null;
  const location = useLocation();
  const { data: campaign, loading, error } = useRecord<CampaignDetail>("/campaigns", editId);

  useEffect(() => {
    if (campaign?.name) setTabTitle(location.pathname, `Edit ${campaign.name}`);
  }, [location.pathname, campaign?.name]);

  if (editId && !campaign) {
    return error
      ? <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground">{loading && <Loader2 className="h-4 w-4 animate-spin" />} Loading campaign…</p>;
  }

  return (
    <CampaignFormBody
      key={editId ?? "new"}
      initial={editId ? campaignToForm(campaign!) : blankCampaignForm()}
      editId={editId}
    />
  );
}
