import { useEffect, useRef, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useRecord } from "@/hooks/useRecord";
import { setTabTitle } from "@/lib/workspaceTabs";
import {
  blankQuoteForm,
  QuotationDialog,
  quoteToForm,
  type LeadV2,
  type QuotationV2,
  type QuoteForm,
} from "./Leads";

const BACK_TO = "/teams/leads?tab=quotations";

function QuotationFormBody({ initial }: { initial: QuoteForm }) {
  const nav = useFormRouteNav(BACK_TO);
  const [form, setForm] = useState<QuoteForm>(() => initial);
  const start = useRef<string>(JSON.stringify(initial));

  return (
    <FormRoute
      backTo={BACK_TO}
      backLabel="Leads & Quotations"
      code="TM-03"
      dirty={JSON.stringify(form) !== start.current}
    >
      <QuotationDialog
        form={form}
        setForm={(f) => (f ? setForm(f) : nav.close())}
        onSaved={(id) => nav.saved(id)}
      />
    </FormRoute>
  );
}

/** TM-03 — New quotation (/teams/leads/quotations/new) and editing one (/teams/leads/quotations/:id/edit) on a page of their own. */
export default function QuotationFormPage() {
  const params = useParams();
  const editId = Number(params.id) > 0 ? Number(params.id) : null;
  const location = useLocation();
  const { data: quote, loading, error } = useRecord<QuotationV2>("/quotations", editId);
  const st = location.state as { prefillLead?: Partial<LeadV2>; lead?: Partial<LeadV2> } | null;
  const prefillLead = st?.prefillLead ?? st?.lead;

  useEffect(() => {
    if (quote?.quote_no) setTabTitle(location.pathname, `Edit ${quote.quote_no}`);
  }, [location.pathname, quote?.quote_no]);

  if (editId && !quote) {
    return error
      ? <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground">{loading && <Loader2 className="h-4 w-4 animate-spin" />} Loading quotation…</p>;
  }

  return (
    <QuotationFormBody
      key={editId ?? "new"}
      initial={editId ? quoteToForm(quote!) : blankQuoteForm(prefillLead)}
    />
  );
}
