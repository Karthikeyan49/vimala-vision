import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { DocumentDrawer } from "./Invoices";

export default function InvoiceDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/accounts/invoices" backLabel="Invoices & Supplier Bills" code="AC-01">
      <DocumentDrawer id={id} isBill={false} onClose={() => navigate("/accounts/invoices")} />
    </RecordRoute>
  );
}
