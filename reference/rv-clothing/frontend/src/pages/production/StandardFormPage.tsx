import { useEffect, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { setTabTitle } from "@/lib/workspaceTabs";
import { StandardForm } from "./Boms";

/**
 * PR-01 — Set a cutting standard (/production/bom/standard) on a page of its own.
 */
export default function StandardFormPage() {
  const [params] = useSearchParams();
  const location = useLocation();
  const state = (location.state as { name?: string } | null) ?? null;
  const nav = useFormRouteNav("/production/bom");
  const item = Number(params.get("item")) > 0 ? Number(params.get("item")) : undefined;
  const school = Number(params.get("school")) > 0 ? Number(params.get("school")) : null;
  const pattern = Number(params.get("pattern")) > 0 ? Number(params.get("pattern")) : null;
  const [dirty, setDirty] = useState(false);
  const [loadedName, setLoadedName] = useState<string | null>(state?.name ?? null);

  useEffect(() => {
    if (loadedName) setTabTitle(location.pathname, `Cutting standard — ${loadedName}`);
  }, [location.pathname, loadedName]);

  return (
    <FormRoute backTo="/production/bom" backLabel="Cutting Standards" code="PR-01" dirty={dirty}>
      <StandardForm
        start={{ item, name: state?.name, school, pattern }}
        onClose={() => nav.goTo("/production/bom")}
        onDone={() => {}}
        onDirtyChange={setDirty}
        onLoadedName={setLoadedName}
      />
    </FormRoute>
  );
}
