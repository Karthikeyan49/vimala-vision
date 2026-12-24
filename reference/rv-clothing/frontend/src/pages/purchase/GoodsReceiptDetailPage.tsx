import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { GrnDrawer } from "./GoodsReceipts";

/** PU-02 — one goods receipt on a page of its own (/purchase/receipts/:id). */
export default function GoodsReceiptDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  return (
    <RecordRoute backTo="/purchase/receipts" backLabel="Goods Receipts" code="PU-02">
      <GrnDrawer id={id} onClose={() => navigate("/purchase/receipts")} onChanged={() => undefined} />
    </RecordRoute>
  );
}
