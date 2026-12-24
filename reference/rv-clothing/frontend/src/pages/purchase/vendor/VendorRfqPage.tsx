import { useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { FormPageLoading, FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useRecord } from "@/hooks/useRecord";
import { newRfq, RfqForm } from "../Rfqs";
import type { Detail } from "../Vendors";

/** An RFQ started from a vendor keeps that vendor selected, using the full existing RFQ form. */
export default function VendorRfqPage() {
  const params = useParams(), id = Number(params.id) > 0 ? Number(params.id) : null;
  const { data, error } = useRecord<Detail>("/vendors", id);
  if (!data) return <FormPageLoading error={error ?? (!id ? "Supplier unavailable." : null)} what="the supplier" />;
  return <PrefilledRfq key={data.party.id} id={data.party.id} name={data.party.name} />;
}

function PrefilledRfq({ id, name }: { id: number; name: string }) {
  const [form, setForm] = useState<Record<string, any>>(() => ({ ...newRfq(), supplier_ids: [{ id, name }] }));
  const start = useRef(JSON.stringify(form));
  const savedId = useRef<number | null>(null);
  const nav = useFormRouteNav(`/purchase/vendors/${id}`);
  return <FormRoute backTo={`/purchase/vendors/${id}`} backLabel={name} code="PU-04" dirty={JSON.stringify(form) !== start.current}>
    <RfqForm form={form} setForm={(f) => { if (f) setForm(f); else if (savedId.current) nav.goTo(`/purchase/rfqs?open=${savedId.current}`); else nav.close(); }} onDone={(rfqId) => { savedId.current = rfqId ?? null; }} />
  </FormRoute>;
}
