import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { VoucherDrawer } from "./Vouchers";

/** SL-08 — one credit voucher on a page of its own (/sales/vouchers/:id). */
export default function VoucherDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  return (
    <RecordRoute backTo="/sales/shifts?view=vouchers" backLabel="Counter & Cash · Credit vouchers" code="SL-08">
      <VoucherDrawer id={id} onClose={() => navigate("/sales/shifts?view=vouchers")} onChanged={() => undefined} />
    </RecordRoute>
  );
}
