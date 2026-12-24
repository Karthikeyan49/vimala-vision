import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { useAuth } from "@/contexts/AuthContext";
import { ItemDrawer } from "./Items";

export default function ItemDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  const { can } = useAuth();
  return (
    <RecordRoute backTo="/inventory/items" backLabel="Items & Variants" code="MD-01">
      <ItemDrawer key={id} id={id} onClose={() => navigate("/inventory/items")} manage={can("masters.manage")} onChanged={() => undefined} onEdit={(d) => navigate(`/inventory/items/${d.item.id}/edit`)} />
    </RecordRoute>
  );
}
