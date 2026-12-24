import { useRef } from "react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { DirectReceiptDialog } from "./GoodsReceipts";

/** PU-02 — Receive without a PO (/purchase/receipts/direct/new): a local or cash purchase, on a page of its own. */
export default function DirectReceiptFormPage() {
  const saved = useRef<number | null>(null);
  const nav = useFormRouteNav("/purchase/receipts");
  const close = () => saved.current ? nav.goTo(`/purchase/receipts/${saved.current}`) : nav.close();
  return (
    <FormRoute backTo="/purchase/receipts" backLabel="Goods Receipts" code="PU-02">
      <DirectReceiptDialog onClose={close} onDone={(id) => { saved.current = id ?? null; }} />
    </FormRoute>
  );
}
