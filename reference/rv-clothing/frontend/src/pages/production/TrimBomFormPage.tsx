import { useLocation, useParams, useSearchParams } from "react-router-dom";
import { FormPageLoading, FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { useRecord } from "@/hooks/useRecord";
import { TrimBomDialog, type TrimBomRow } from "./Boms";

/**
 * PR-01 — Add a trim to a garment's BOM (/production/bom/trims/new) or change one (/production/bom/trims/:id/edit) on a
 * page of its own; back to the Trims tab. Direct edits / refreshes fetch GET /bom-trims/:id.
 */
export default function TrimBomFormPage() {
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const stateRow = (useLocation().state as { row?: TrimBomRow } | null)?.row;
  const nav = useFormRouteNav("/production/bom?tab=trims");
  const editId = Number(id) > 0 ? Number(id) : null;
  const paramItemId = !editId && Number(searchParams.get("output_item_id")) > 0 ? Number(searchParams.get("output_item_id")) : undefined;
  const paramSchoolId = !editId && Number(searchParams.get("school_id")) > 0 ? Number(searchParams.get("school_id")) : undefined;
  const paramPatternId = !editId && Number(searchParams.get("pattern_id")) > 0 ? Number(searchParams.get("pattern_id")) : undefined;
  const hasStateRow = Boolean(editId && stateRow && stateRow.id === editId);
  const rec = useRecord<TrimBomRow>("/bom-trims", editId && !hasStateRow ? editId : null);
  const row = hasStateRow ? stateRow : rec.data;

  if (editId && !row) {
    return <FormPageLoading error={rec.error} what="the trim line" />;
  }
  return (
    <FormRoute backTo="/production/bom?tab=trims" backLabel="Trims" code="PR-01">
      <TrimBomDialog
        key={row?.id ?? `new-${paramItemId ?? ""}-${paramSchoolId ?? ""}-${paramPatternId ?? ""}`}
        initial={editId && row ? row : ({ is_active: true, output_item_id: paramItemId, school_id: paramSchoolId, pattern_id: paramPatternId } as Partial<TrimBomRow>)}
        onClose={nav.close}
        onDone={() => nav.saved(null)}
      />
    </FormRoute>
  );
}
