import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { PaymentDrawer } from "./Payments";

export default function PaymentDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/accounts/payments" backLabel="Payments & Outstanding" code="AC-02">
      <PaymentDrawer paymentId={id} onClose={() => navigate("/accounts/payments")} />
    </RecordRoute>
  );
}
