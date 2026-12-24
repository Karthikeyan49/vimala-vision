import { useEffect, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { newPayment, PaymentForm } from "./Payments";

interface PaymentPrefillState {
  prefillPayment?: Record<string, unknown>;
  direction?: "in" | "out";
  party?: { id: number; name: string };
  docId?: number;
  docIds?: number[];
  notes?: string;
}

function paymentFromRoute(urlDirection: "in" | "out" | null, state: unknown): Record<string, any> {
  const raw = (state ?? {}) as PaymentPrefillState;
  const pre = (raw.prefillPayment ?? raw) as PaymentPrefillState;
  const direction: "in" | "out" = urlDirection ?? (pre.direction === "out" ? "out" : "in");
  const docIds = Array.isArray(pre.docIds) ? pre.docIds : pre.docId ? [Number(pre.docId)] : [];
  return newPayment({
    direction,
    party: pre.party ?? null,
    docIds,
    ...(pre.notes ? { notes: pre.notes } : {}),
  });
}

/** AC-02 — Receive payment / Pay supplier (/accounts/payments/new?direction=in|out) on a page of its own. */
export default function PaymentFormPage() {
  const [params] = useSearchParams();
  const location = useLocation();
  const rawDir = params.get("direction");
  const urlDirection: "in" | "out" | null = rawDir === "out" ? "out" : rawDir === "in" ? "in" : null;
  const nav = useFormRouteNav("/accounts/payments");
  const [form, setForm] = useState<Record<string, any>>(() => paymentFromRoute(urlDirection, location.state));
  const start = useRef<string>(JSON.stringify(form));

  useEffect(() => {
    if (!urlDirection || form.direction === urlDirection) return;
    const next = paymentFromRoute(urlDirection, location.state);
    start.current = JSON.stringify(next);
    setForm(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlDirection]);

  return (
    <FormRoute
      backTo="/accounts/payments"
      backLabel="Payments & Outstanding"
      code="AC-02"
      dirty={JSON.stringify(form) !== start.current}
    >
      <PaymentForm form={form} setForm={(f) => (f ? setForm(f) : nav.close())} onDone={(id) => nav.saved(id)} />
    </FormRoute>
  );
}
