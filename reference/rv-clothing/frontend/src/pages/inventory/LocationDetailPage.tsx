import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { RecordRoute } from "@/components/erp/recordSurface";
import { useAuth } from "@/contexts/AuthContext";
import { LocationDrawer, StaffDialog } from "./Locations";

export default function LocationDetailPage() {
  const params = useParams();
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const navigate = useNavigate();
  const { can } = useAuth();
  const [staffFor, setStaffFor] = useState<{ id: number; name: string; user_ids: number[] } | null>(null);
  const [version, setVersion] = useState(0);
  return (
    <RecordRoute backTo="/inventory/locations" backLabel="Locations" code="MD-04">
      <LocationDrawer key={`${id}-${version}`} id={id} onClose={() => navigate("/inventory/locations")} manage={can("masters.manage")} canAssign={can("users.manage")} onEdit={(l) => navigate(`/inventory/locations/${l.id}/edit`)} onStaff={(id, name, ids) => setStaffFor({ id, name, user_ids: ids })} />
      {staffFor && <StaffDialog init={staffFor} onClose={() => setStaffFor(null)} onDone={() => { setStaffFor(null); setVersion((v) => v + 1); }} />}
    </RecordRoute>
  );
}
