import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { DocumentDrawer } from "./Invoices";

export default function SupplierBillDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/accounts/invoices?tab=bills" backLabel="Supplier Bills" code="AC-01">
      <DocumentDrawer id={id} isBill onClose={() => navigate("/accounts/invoices?tab=bills")} />
    </RecordRoute>
  );
}
