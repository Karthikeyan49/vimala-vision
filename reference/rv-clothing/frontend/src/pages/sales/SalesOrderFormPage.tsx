import { useEffect, useRef, useState } from "react";
import { useLocation, useParams, useSearchParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useRecord } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { setTabTitle } from "@/lib/workspaceTabs";
import type { QuotationV2 } from "@/pages/teams/Leads";
import { blankLine, newOrder, SoForm, soToForm, type SoDetail } from "./SalesOrders";

interface OrderNewState {
  prefillParty?: { id: number; name: string };
  prefillQuotation?: QuotationV2;
  prefillSchoolId?: number | null;
  prefillChannel?: string;
}

function orderFromQuotation(
  warehouse: number | null,
  q: QuotationV2,
  partyFallback?: { id: number; name: string },
) {
  const isSchool = Boolean(q.school_id || q.lead_org_type === "school");
  const mappedLines = (q.lines ?? [])
    .filter((l) => l.variant_id)
    .map((l) => ({
      ...blankLine(),
      variant_id: l.variant_id,
      label: l.description,
      uom: l.uom ?? "pc",
      qty: String(l.qty),
      rate: String(l.rate),
      tax_rate: l.tax_rate,
      tax_included: true,
    }));
  return newOrder(warehouse, {
    channel: isSchool ? "school" : "wholesale",
    party_id: q.party_id ?? partyFallback?.id ?? null,
    customer_name: q.customer_name ?? partyFallback?.name,
    school_id: q.school_id ?? null,
    ship_to: [q.customer_address, q.customer_city].filter(Boolean).join(", "),
    notes: q.notes ?? "",
    lines: mappedLines.length ? mappedLines : [blankLine()],
  });
}

/**
 * SL-01 — New order (/sales/orders/new) and editing one (/sales/orders/:id/edit) on a page of their own
 * (docs/UI-COMPONENT-GUIDE.md §7). Saving returns to the list with the order open.
 */
export default function SalesOrderFormPage() {
  const params = useParams();
  const editId = Number(params.id) > 0 ? Number(params.id) : null;
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const quoteIdParam = !editId && Number(searchParams.get("quotation_id")) > 0 ? Number(searchParams.get("quotation_id")) : null;
  const partyIdParam = !editId && Number(searchParams.get("party_id")) > 0 ? Number(searchParams.get("party_id")) : null;
  const st = (location.state as OrderNewState | null) ?? null;
  const { stockLocations } = useReference();
  const warehouse = stockLocations.find((l) => l.type === "warehouse")?.id ?? null;
  const nav = useFormRouteNav("/sales/orders");
  const needQuoteLoad = Boolean(!editId && quoteIdParam && !st?.prefillQuotation);
  const [form, setForm] = useState<Record<string, any> | null>(() => {
    if (editId || needQuoteLoad) return null;
    if (st?.prefillQuotation) {
      return orderFromQuotation(warehouse, st.prefillQuotation, st.prefillParty);
    }
    if (st?.prefillParty || st?.prefillSchoolId || partyIdParam) {
      const isSchool = Boolean(st?.prefillSchoolId) || st?.prefillChannel === "school";
      return newOrder(warehouse, {
        channel: isSchool ? "school" : "wholesale",
        party_id: st?.prefillParty?.id ?? partyIdParam ?? null,
        customer_name: st?.prefillParty?.name,
        school_id: st?.prefillSchoolId ?? null,
      });
    }
    return newOrder(warehouse, {});
  });
  const start = useRef<string | null>(form ? JSON.stringify(form) : null);
  const { data: so, loading, error } = useRecord<SoDetail>("/sales-orders", editId);
  const { data: quote, loading: quoteLoading, error: quoteError } = useRecord<QuotationV2>("/quotations", needQuoteLoad ? quoteIdParam : null);

  useEffect(() => {
    if (!so) return;
    const f = soToForm(so);
    start.current = JSON.stringify(f);
    setForm(f);
  }, [so]);

  useEffect(() => {
    if (!needQuoteLoad || !quote) return;
    const f = orderFromQuotation(warehouse, quote, st?.prefillParty);
    start.current = JSON.stringify(f);
    setForm(f);
  }, [needQuoteLoad, quote, warehouse, st?.prefillParty]);

  const prefilledPartyId = st?.prefillParty?.id ?? partyIdParam;
  // The customer's record can supply a delivery address and its linked school.
  useEffect(() => {
    if (editId || quoteIdParam || st?.prefillQuotation || !prefilledPartyId) return;
    let live = true;
    api.get<{ party?: { id: number; name: string; address?: string | null; shipping_address?: string | null; city?: string | null }; schools?: { id: number }[] }>(`/parties/${prefilledPartyId}`).then((r) => {
      if (!live) return;
      const party = r.data?.party;
      const schoolId = r.data?.schools?.length === 1 ? r.data.schools[0].id : null;
      setForm((prev) => {
        if (!prev || prev.party_id !== prefilledPartyId) return prev;
        const next = {
          ...prev,
          party_id: party?.id ?? prev.party_id,
          customer_name: prev.customer_name || party?.name,
          ship_to: prev.ship_to || (party ? [party.name, party.shipping_address || party.address, party.city].filter(Boolean).join(", ") : ""),
          school_id: prev.school_id ?? schoolId,
          channel: !st?.prefillChannel && schoolId && start.current === JSON.stringify(prev) ? "school" : prev.channel,
        };
        if (start.current && JSON.stringify(prev) === start.current) start.current = JSON.stringify(next);
        return next;
      });
    }).catch(() => undefined);
    return () => { live = false; };
  }, [editId, quoteIdParam, prefilledPartyId, st?.prefillQuotation, st?.prefillChannel]);

  // Reference data may arrive after the page: the default warehouse then fills in.
  useEffect(() => {
    if (!editId && warehouse && form && !form.fulfil_location_id) {
      const next = { ...form, fulfil_location_id: warehouse };
      if (start.current === JSON.stringify(form)) start.current = JSON.stringify(next);
      setForm(next);
    }
  }, [warehouse, editId, form]);
  useEffect(() => { if (so?.so_no) setTabTitle(location.pathname, `Edit ${so.so_no}`); }, [location.pathname, so?.so_no]);

  if (!form) {
    const err = error || quoteError;
    const busy = loading || quoteLoading;
    return err
      ? <p className="rounded-lg border border-destructive/35 bg-destructive/10 px-4 py-3 text-sm text-destructive">{err}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground">{busy && <Loader2 className="h-4 w-4 animate-spin" />} {needQuoteLoad ? "Loading quotation…" : "Loading the order…"}</p>;
  }
  return (
    <FormRoute backTo="/sales/orders" backLabel="Sales Orders" code="SL-01" dirty={start.current !== null && JSON.stringify(form) !== start.current}>
      <SoForm form={form} setForm={(f) => (f ? setForm(f) : nav.close())} onDone={(id) => nav.saved(id)} />
    </FormRoute>
  );
}
