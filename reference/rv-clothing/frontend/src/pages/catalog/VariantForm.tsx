import { useState } from "react";
import { FormDialog } from "@/components/erp/FormDialog";
import { ChoiceChips, MoneyInput, SuggestSelect } from "@/components/forms";
import { Field } from "@/components/raymond/Field";
import { Input } from "@/components/ui/input";
import { COLOUR_CHOICES } from "./itemSuggestions";
import { useAuth } from "@/contexts/AuthContext";
import { api } from "@/lib/api/admin";

export type VariantTier = "basic" | "standard" | "premium";
const TIER_OPTIONS: { value: VariantTier; label: string }[] = [
  { value: "basic", label: "Basic" },
  { value: "standard", label: "Standard" },
  { value: "premium", label: "Premium" },
];

export interface SavedVariant { id: number; size: string | null; colour: string | null; variant_sku: string }

/**
 * One more size (colour, model, quality tier) of an item: "Add variant" on the item's page and "New size" while an
 * order is being typed are this same form.
 */
export function VariantFormDialog({ item, title, size = "", colour = "", existingTiers = [], onClose, onDone }: {
  item: { id: number; sku: string; item_type: string };
  title?: string;
  /** What was typed in the picker. */
  size?: string;
  colour?: string;
  existingTiers?: VariantTier[];
  onClose: () => void;
  onDone: (saved: SavedVariant) => void;
}) {
  const essential = item.item_type === "essential";
  const { can } = useAuth();
  const canPrice = can("prices.manage");
  const taken = new Set(existingTiers);
  const [v, setV] = useState({ size, colour, model: "", capacity: "", barcode: "", rate: "", tier: (TIER_OPTIONS.find((t) => !taken.has(t.value))?.value ?? "basic") as VariantTier });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (patch: Partial<typeof v>) => setV({ ...v, ...patch });
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={title ?? `Add ${essential ? "quality tier" : "variant"} to ${item.sku}`} size="md" submitLabel={title ? "Add size" : "Add variant"} onFieldErrors={setErrors}
      onSubmit={async ({ idempotencyKey }) => {
        const body = essential
          ? { tier: v.tier, rate: v.rate || null, colour: v.colour || null, barcode: v.barcode || null }
          : { size: v.size || null, colour: v.colour || null, model: v.model || null, capacity: v.capacity || null, barcode: v.barcode || null, ...(canPrice && v.rate ? { rate: Number(v.rate) } : {}) };
        const r = await api.post<SavedVariant>(`/items/${item.id}/variants`, body, { idempotencyKey });
        onDone(r.data);
        return r;
      }}>
      {essential ? (
        <>
          <Field label="Quality tier" required error={errors.tier}>
            <ChoiceChips value={v.tier} onChange={(tier) => set({ tier: tier as VariantTier })} options={TIER_OPTIONS.map((t) => ({ ...t, disabled: taken.has(t.value) }))} />
          </Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Selling rate" required error={errors.rate}><MoneyInput value={v.rate} onChange={(rate) => set({ rate })} /></Field>
            <Field label="Barcode" error={errors.barcode} hint="Leave empty to give one later"><Input value={v.barcode} onChange={(e) => set({ barcode: e.target.value })} /></Field>
          </div>
        </>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Size" error={errors.size}><Input autoFocus value={v.size} onChange={(e) => set({ size: e.target.value })} /></Field>
            <Field label="Colour" error={errors.colour}><SuggestSelect what="colour" value={v.colour} onChange={(colour) => set({ colour })} suggestions={COLOUR_CHOICES} /></Field>
            <Field label="Model" error={errors.model} hint="Bags and the like"><Input value={v.model} onChange={(e) => set({ model: e.target.value })} /></Field>
            <Field label="Capacity" error={errors.capacity} hint="Bottles, e.g. 750 ml"><Input value={v.capacity} onChange={(e) => set({ capacity: e.target.value })} /></Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Barcode" error={errors.barcode} hint="Leave empty to give one later"><Input value={v.barcode} onChange={(e) => set({ barcode: e.target.value })} /></Field>
            {canPrice && <Field label="Selling price" error={errors.rate}><MoneyInput value={v.rate} onChange={(rate) => set({ rate })} /></Field>}
          </div>
        </>
      )}
    </FormDialog>
  );
}
