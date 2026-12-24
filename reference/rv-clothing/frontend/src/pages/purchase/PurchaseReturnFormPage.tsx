import { useRef } from "react";
import { useSearchParams } from "react-router-dom";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { ReturnForm } from "./PurchaseReturns";

/** PU-05 — New purchase return (/purchase/returns/new?grn_id=… or ?supplier_id=…) on a page of its own. */
export default function PurchaseReturnFormPage() {
  const [params] = useSearchParams();
  const saved = useRef<number | null>(null);
  const nav = useFormRouteNav("/purchase/returns");
  const close = () => saved.current ? nav.goTo(`/purchase/returns/${saved.current}`) : nav.close();
  const grn = Number(params.get("grn_id")) || null;
  const supplier = Number(params.get("supplier_id")) || null;
  const init = { mode: grn || !supplier ? "grn" : "vendor", grn_id: grn, supplier_id: supplier };
  return (
    <FormRoute backTo="/purchase/returns" backLabel="Purchase Returns" code="PU-05">
      <ReturnForm init={init} onClose={close} onDone={(id) => { saved.current = id ?? null; }} />
    </FormRoute>
  );
}
