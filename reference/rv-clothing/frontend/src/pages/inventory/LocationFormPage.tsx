import { useEffect, useRef, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useRecord } from "@/hooks/useRecord";
import { setTabTitle } from "@/lib/workspaceTabs";
import { blankLocation, LocationForm, locationToForm, type LocationRow } from "./Locations";

/**
 * MD-04 — Add location (/inventory/locations/new) and editing one (/inventory/locations/:id/edit)
 * on a page of their own. Saving returns to the list with the saved location drawer open.
 */
export default function LocationFormPage() {
  const params = useParams();
  const editId = Number(params.id) > 0 ? Number(params.id) : null;
  const location = useLocation();
  const nav = useFormRouteNav("/inventory/locations");
  const [form, setForm] = useState<Record<string, any> | null>(() => (editId ? null : blankLocation()));
  const start = useRef<string | null>(form ? JSON.stringify(form) : null);
  const { data, loading, error } = useRecord<{ location: LocationRow }>("/locations", editId);

  useEffect(() => {
    if (!data?.location) return;
    const f = locationToForm(data.location);
    start.current = JSON.stringify(f);
    setForm(f);
  }, [data]);
  useEffect(() => { if (data?.location.name) setTabTitle(location.pathname, `Edit ${data.location.name}`); }, [location.pathname, data?.location.name]);

  if (!form) {
    return error
      ? <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground">{loading && <Loader2 className="h-4 w-4 animate-spin" />} Loading the location…</p>;
  }
  return (
    <FormRoute backTo="/inventory/locations" backLabel="Locations" code="MD-04" dirty={start.current !== null && JSON.stringify(form) !== start.current}>
      <LocationForm form={form} setForm={(f) => (f ? setForm(f) : nav.close())} onDone={(id) => nav.saved(id ?? editId)} />
    </FormRoute>
  );
}
