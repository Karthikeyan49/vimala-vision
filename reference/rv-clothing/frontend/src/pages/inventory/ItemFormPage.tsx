import { useEffect, useRef, useState } from "react";
import { useLocation, useParams, useSearchParams } from "react-router-dom";
import { Copy, Loader2 } from "lucide-react";
import { FormRoute, useFormRouteNav } from "@/components/erp/formSurface";
import { ItemPicker } from "@/components/erp/Pickers";
import { FieldGroup } from "@/components/forms";
import { Field } from "@/components/raymond/Field";
import { useRecord } from "@/hooks/useRecord";
import { setTabTitle } from "@/lib/workspaceTabs";
import { blankItem, copyFromItemDetail, ItemFormDialog, UOM_FOR, type ItemFormState } from "@/pages/catalog/ItemForm";
import type { ItemType } from "@/types/common";
import { toFormState, type ItemDetail } from "./Items";

/**
 * MD-01 — New item (/inventory/items/new) and editing one (/inventory/items/:id/edit) on a page of their own.
 * Supports copying an existing item (?from=<id> or the Copy-from picker). Saving returns to the list with the saved item drawer open.
 */
export default function ItemFormPage() {
  const params = useParams();
  const [searchParams] = useSearchParams();
  const editId = Number(params.id) > 0 ? Number(params.id) : null;
  const fromParam = Number(searchParams.get("from"));
  const location = useLocation();
  const nav = useFormRouteNav("/inventory/items");
  const [copySourceId, setCopySourceId] = useState<number | null>(() => (!editId && fromParam > 0 ? fromParam : null));
  const [copyLabel, setCopyLabel] = useState<string | null>(null);
  const appliedCopyId = useRef<number | null>(null);
  const [form, setForm] = useState<ItemFormState | null>(() => {
    if (editId) return null;
    const st = location.state as { item_type?: ItemType } | null;
    const b = blankItem();
    const type = st?.item_type;
    if (type && UOM_FOR[type]) {
      return {
        ...b,
        item_type: type,
        uom: UOM_FOR[type],
        sourcing: type === "accessory" || type === "essential" ? "purchased" : b.sourcing,
        tax_rate: type === "essential" ? "12" : b.tax_rate,
      };
    }
    return b;
  });
  const start = useRef<string | null>(form ? JSON.stringify(form) : null);
  const { data, loading, error } = useRecord<ItemDetail>("/items", editId);
  const { data: copyData, loading: copyLoading, error: copyError } = useRecord<ItemDetail>("/items", !editId ? copySourceId : null);

  useEffect(() => {
    if (!data) return;
    const f = toFormState(data);
    start.current = JSON.stringify(f);
    setForm(f);
  }, [data]);
  useEffect(() => {
    if (editId || !copyData || copyData.item.id !== copySourceId || appliedCopyId.current === copyData.item.id) return;
    appliedCopyId.current = copyData.item.id;
    const copied = copyFromItemDetail(copyData);
    if (fromParam > 0 && copyData.item.id === fromParam) start.current = JSON.stringify(copied);
    setCopyLabel(`${copyData.item.sku} — ${copyData.item.name}`);
    setForm(copied);
  }, [editId, copyData, copySourceId, fromParam]);
  useEffect(() => { if (data?.item.sku) setTabTitle(location.pathname, `Edit ${data.item.sku}`); }, [location.pathname, data?.item.sku]);

  if (!form) {
    return error
      ? <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground">{loading && <Loader2 className="h-4 w-4 animate-spin" />} Loading the item…</p>;
  }
  const copySlot = !editId ? (
    <FieldGroup title="Start from another item" icon={Copy} cols={1}>
      <Field label="Copy from an existing item" hint="Copies item details and sizes. Enter a new SKU." error={copyError ?? undefined}>
        <ItemPicker
          value={copySourceId}
          selectedLabel={copyLabel}
          placeholder="Pick an item to copy from…"
          create={false}
          onChange={(hit) => {
            if (!hit) {
              setCopySourceId(null);
              setCopyLabel(null);
              appliedCopyId.current = null;
              return;
            }
            appliedCopyId.current = null;
            setCopySourceId(hit.id);
            setCopyLabel(`${hit.sku} — ${hit.name}`);
          }}
        />
        {copyLoading && <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading item details…</p>}
      </Field>
    </FieldGroup>
  ) : undefined;

  return (
    <FormRoute backTo="/inventory/items" backLabel="Items & Variants" code="MD-01" dirty={start.current !== null && JSON.stringify(form) !== start.current}>
      <ItemFormDialog form={form} setForm={(f) => (f ? setForm(f) : nav.close())} editId={editId} existingSizes={data?.variants.filter((v) => v.size && !v.tier)} topSlot={copySlot} onDone={(saved) => nav.saved(saved.id)} />
    </FormRoute>
  );
}
