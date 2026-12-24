import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { MessageDrawer } from "./Messages";

export default function MessageDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();

  return (
    <RecordRoute backTo="/settings/messages" backLabel="Messages" code="ST-03">
      <MessageDrawer key={id} id={id} onClose={() => navigate("/settings/messages")}  />
    </RecordRoute>
  );
}
