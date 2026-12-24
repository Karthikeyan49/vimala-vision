import { useEffect, useRef, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useRecord } from "@/hooks/useRecord";
import { setTabTitle } from "@/lib/workspaceTabs";
import { blankLeadForm, LeadFormDialog, leadToForm, type LeadForm, type LeadV2 } from "./Leads";

const BACK_TO = "/teams/leads";

function LeadFormBody({ initial }: { initial: LeadForm }) {
  const nav = useFormRouteNav(BACK_TO);
  const [form, setForm] = useState<LeadForm>(() => initial);
  const start = useRef<string>(JSON.stringify(initial));

  return (
    <FormRoute
      backTo={BACK_TO}
      backLabel="Leads & Quotations"
      code="TM-03"
      dirty={JSON.stringify(form) !== start.current}
    >
      <LeadFormDialog
        form={form}
        setForm={(f) => (f ? setForm(f) : nav.close())}
        onSaved={(id) => nav.saved(id)}
      />
    </FormRoute>
  );
}

/** TM-03 — New lead (/teams/leads/new) and editing one (/teams/leads/:id/edit) on a page of their own. */
export default function LeadFormPage() {
  const params = useParams();
  const editId = Number(params.id) > 0 ? Number(params.id) : null;
  const location = useLocation();
  const { data: lead, loading, error } = useRecord<LeadV2>("/leads", editId);

  useEffect(() => {
    if (lead) setTabTitle(location.pathname, `Edit ${lead.lead_no || lead.name}`);
  }, [location.pathname, lead]);

  if (editId && !lead) {
    return error
      ? <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground">{loading && <Loader2 className="h-4 w-4 animate-spin" />} Loading lead…</p>;
  }

  return (
    <LeadFormBody
      key={editId ?? "new"}
      initial={editId ? leadToForm(lead!) : blankLeadForm()}
    />
  );
}
