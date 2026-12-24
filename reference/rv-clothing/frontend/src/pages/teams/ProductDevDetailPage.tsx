import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { DevDrawer, StageMoveDialog } from "./ProductDev";
import type { DevItem, DevStage } from "./shared";

export default function ProductDevDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  const [moving, setMoving] = useState<{ item: DevItem; toStage: DevStage } | null>(null);
  const [version, setVersion] = useState(0);
  return (
    <RecordRoute backTo="/teams/product-dev" backLabel="Product Development" code="TM-04">
      <DevDrawer key={`${id}-${version}`} id={id} onClose={() => navigate("/teams/product-dev")} onChanged={() => undefined} onEdit={(item) => navigate(`/teams/product-dev/${item.id}/edit`)} onMove={(item, toStage) => setMoving({ item, toStage })} />
      {moving && <StageMoveDialog item={moving.item} initialStage={moving.toStage} onClose={() => setMoving(null)} onSaved={() => { setMoving(null); setVersion((v) => v + 1); }} />}
    </RecordRoute>
  );
}
