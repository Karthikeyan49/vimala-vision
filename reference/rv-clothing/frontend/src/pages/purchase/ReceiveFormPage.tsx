import { useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { FormPageLoading, FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useFetch } from "@/hooks/useRecord";
import { PickPoDialog } from "./GoodsReceipts";
import { ReceiveDialog } from "./ReceiveDialog";
import type { PoForReceipt } from "./receiptHelpers";

/**
 * PU-02 — Receive goods against a PO on a page of its own: /purchase/receipts/new first asks which open PO, then
 * /purchase/receipts/new?po=ID takes the lines, rolls, lots and QC. From the PO's page (&from=po) it goes back there;
 * otherwise to Goods Receipts.
 */
export default function ReceiveFormPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const poId = Number(params.get("po")) || null;
  const back = params.get("from") === "po" && poId ? `/purchase/orders/${poId}` : "/purchase/receipts";
  const saved = useRef<number | null>(null);
  const nav = useFormRouteNav(back);
  const close = () => saved.current ? nav.goTo(`/purchase/receipts/${saved.current}`) : nav.close();
  const po = useFetch<PoForReceipt>(poId ? `/purchase-orders/${poId}` : null);
  if (!poId) {
    return (
      <FormRoute backTo={back} backLabel="Goods Receipts" code="PU-02">
        <PickPoDialog onClose={nav.close} onPicked={(p) => navigate(`/purchase/receipts/new?po=${p.id}`)} />
      </FormRoute>
    );
  }
  if (!po.data) return <FormPageLoading error={po.error} what="the PO" />;
  return (
    <FormRoute backTo={back} backLabel={back === "/purchase/receipts" ? "Goods Receipts" : po.data.po_no} code="PU-02">
      <ReceiveDialog po={po.data} onClose={close} onDone={(id) => { saved.current = id ?? null; }} />
    </FormRoute>
  );
}
