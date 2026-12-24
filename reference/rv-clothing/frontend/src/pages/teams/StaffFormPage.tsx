import { useEffect, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useRecord } from "@/hooks/useRecord";
import { setTabTitle } from "@/lib/workspaceTabs";
import { newStaff, StaffForm, type StaffRow } from "./Staff";

/** MD-08 — Add staff (/teams/staff/new) and editing one (/teams/staff/:id/edit) on a page of their own. */
export default function StaffFormPage() {
  const params = useParams();
  const editId = Number(params.id) > 0 ? Number(params.id) : null;
  const location = useLocation();
  const nav = useFormRouteNav("/teams/staff");
  const { data: staff, loading, error } = useRecord<StaffRow>("/staff", editId);
  const [startVal] = useState<Partial<StaffRow>>(() => newStaff());
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (staff?.name) setTabTitle(location.pathname, `Edit ${staff.name}`);
  }, [location.pathname, staff?.name]);

  if (editId && !staff) {
    return error
      ? <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground">{loading && <Loader2 className="h-4 w-4 animate-spin" />} Loading staff record…</p>;
  }

  return (
    <FormRoute backTo="/teams/staff" backLabel="Staff" code="MD-08" dirty={dirty}>
      <StaffForm
        start={editId ? staff! : startVal}
        onClose={() => nav.close()}
        onDone={(id) => nav.saved(id)}
        onDirtyChange={setDirty}
      />
    </FormRoute>
  );
}
