import { useEffect, useRef, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useRecord } from "@/hooks/useRecord";
import { setTabTitle } from "@/lib/workspaceTabs";
import { blankSchool, SchoolForm, schoolToForm, type SchoolRow } from "./Schools";

/**
 * MD-02 — New school (/schools/setup/new) and editing one (/schools/setup/:id/edit)
 * on pages of their own. Saving returns to the list with the saved school drawer open.
 */
export default function SchoolFormPage() {
  const params = useParams();
  const editId = Number(params.id) > 0 ? Number(params.id) : null;
  const location = useLocation();
  const nav = useFormRouteNav("/schools/setup");
  const [form, setForm] = useState<Record<string, any> | null>(() => (editId ? null : blankSchool()));
  const start = useRef<string | null>(form ? JSON.stringify(form) : null);
  const { data, loading, error } = useRecord<{ school: SchoolRow }>("/schools", editId);

  useEffect(() => {
    if (!data?.school) return;
    const f = schoolToForm(data.school);
    start.current = JSON.stringify(f);
    setForm(f);
  }, [data]);
  useEffect(() => { if (data?.school.name) setTabTitle(location.pathname, `Edit ${data.school.name}`); }, [location.pathname, data?.school.name]);

  if (!form) {
    return error
      ? <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground">{loading && <Loader2 className="h-4 w-4 animate-spin" />} Loading the school…</p>;
  }
  return (
    <FormRoute backTo="/schools/setup" backLabel="Schools & Sizes" code="MD-02" dirty={start.current !== null && JSON.stringify(form) !== start.current}>
      <SchoolForm form={form} setForm={(f) => (f ? setForm(f) : nav.close())} onDone={(id) => nav.saved(id ?? editId)} />
    </FormRoute>
  );
}
