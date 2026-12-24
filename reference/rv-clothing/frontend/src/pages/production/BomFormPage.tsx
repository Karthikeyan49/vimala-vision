import { useEffect, useRef, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useRecord } from "@/hooks/useRecord";
import { setTabTitle } from "@/lib/workspaceTabs";
import { BomForm, bomToReviseForm, newBomForm, type BomRow } from "./Boms";

/**
 * PR-01 — Single-size BOM (/production/bom/new) and revising an existing BOM version
 * (/production/bom/:id/edit) on pages of their own.
 */
export default function BomFormPage() {
  const params = useParams();
  const editId = Number(params.id) > 0 ? Number(params.id) : null;
  const location = useLocation();
  const state = (location.state as { bom_type?: "uniform" | "cut_kit" } | null) ?? null;
  const nav = useFormRouteNav("/production/bom");
  const [form, setForm] = useState<Record<string, any> | null>(() => (editId ? null : newBomForm(state?.bom_type)));
  const start = useRef<string | null>(form ? JSON.stringify(form) : null);
  const { data, loading, error } = useRecord<{ bom: BomRow }>("/boms", editId);

  useEffect(() => {
    if (!data?.bom) return;
    const f = bomToReviseForm(data.bom);
    start.current = JSON.stringify(f);
    setForm(f);
  }, [data]);
  useEffect(() => {
    if (data?.bom.output_name) {
      setTabTitle(location.pathname, `Revise ${data.bom.output_name}${data.bom.size ? ` · ${data.bom.size}` : ""}`);
    }
  }, [location.pathname, data?.bom.output_name, data?.bom.size]);

  if (!form) {
    return error
      ? <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground">{loading && <Loader2 className="h-4 w-4 animate-spin" />} Loading the cutting standard…</p>;
  }
  return (
    <FormRoute backTo="/production/bom" backLabel="Cutting Standards" code="PR-01" dirty={start.current !== null && JSON.stringify(form) !== start.current}>
      <BomForm form={form} setForm={(f) => (f ? setForm(f) : nav.goTo("/production/bom"))} onDone={() => {}} />
    </FormRoute>
  );
}
