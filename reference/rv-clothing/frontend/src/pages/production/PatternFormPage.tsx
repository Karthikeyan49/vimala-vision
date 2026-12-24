import { useEffect, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useAuth } from "@/contexts/AuthContext";
import { setTabTitle } from "@/lib/workspaceTabs";
import { PatternForm, type PatternDetail } from "./Patterns";

/**
 * PR-08 — New pattern (/production/patterns/new) and editing or viewing one
 * (/production/patterns/:id/edit) on pages of their own.
 */
export default function PatternFormPage() {
  const { can } = useAuth();
  const manage = can(["production.manage", "cutting.manage"]);
  const params = useParams();
  const editId = Number(params.id) > 0 ? Number(params.id) : null;
  const location = useLocation();
  const nav = useFormRouteNav("/production/patterns");
  const [dirty, setDirty] = useState(false);
  const [loaded, setLoaded] = useState<PatternDetail | null>(null);

  useEffect(() => {
    if (loaded?.name) {
      setTabTitle(location.pathname, `${manage ? "Edit" : "View"} ${loaded.name}`);
    }
  }, [location.pathname, loaded?.name, manage]);

  return (
    <FormRoute backTo="/production/patterns" backLabel="Patterns" code="PR-08" dirty={dirty}>
      <PatternForm
        id={editId}
        readOnly={!manage}
        onClose={() => nav.goTo("/production/patterns")}
        onDone={() => {}}
        onDirtyChange={setDirty}
        onLoaded={setLoaded}
      />
    </FormRoute>
  );
}
