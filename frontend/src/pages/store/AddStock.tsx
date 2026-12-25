import { useState } from "react";
import { FormDialog } from "@/components/erp/FormDialog";
import { NumberStepper, SegmentedControl } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api/admin";
import { formatQty } from "@/lib/format";
import { macsIn } from "./GoodsReceipt";
import type { Item } from "./Items";

/** Stock counted by hand: what was there on the first day, or a correction after a count. Bought goods come through a goods receipt. */
export function AddStockDialog({ item, onClose, onSaved }: { item: Item; onClose: () => void; onSaved: (i: Item) => void }) {
  const [form, setForm] = useState({ why: "opening" as "opening" | "correction", quantity: "", make: "", macs: "", note: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  const macs = macsIn(form.macs);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Add stock: ${item.name}`} submitLabel="Save stock" size="md" onFieldErrors={setErrors} description="For the opening stock or a correction. Goods you buy come in through a goods receipt."
      onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = await api.post<Item>(`/admin/products/${item.id}/stock`, item.serialised ? { why: "opening", make: form.make, macs, note: form.note } : { why: form.why, quantity: Number(form.quantity), note: form.note }, { idempotencyKey }); onSaved(r.data); return r; }}>
      {item.serialised ? <>
        <Field label="Make" required error={errors.make}><Input autoFocus value={form.make} onChange={(e) => set({ make: e.target.value })} /></Field>
        <Field label="MAC of each one" required error={errors.macs} hint={`${macs.length} read. Paste a list, or scan them one after another.`}><Textarea rows={6} className="font-mono text-sm" value={form.macs} onChange={(e) => set({ macs: e.target.value })} placeholder={"A0:B1:C2:D3:E4:F5\nA0B1C2D3E4F6"} /></Field>
      </> : <>
        <Field label="Why" required><SegmentedControl ariaLabel="Why" value={form.why} onChange={(why) => set({ why })} options={[{ value: "opening", label: "Opening stock" }, { value: "correction", label: "Correct after counting" }]} /></Field>
        <Field label="Quantity" required error={errors.quantity} hint={form.why === "correction" ? `${formatQty(item.on_hand)} ${item.unit} in the store now. Use minus to take away.` : undefined}><NumberStepper autoFocus value={form.quantity} onChange={(quantity) => set({ quantity })} uom={item.unit} allowNegative={form.why === "correction"} /></Field>
      </>}
      <Field label={form.why === "correction" ? "Reason" : "Note"} required={form.why === "correction"} error={errors.note}><Input value={form.note} onChange={(e) => set({ note: e.target.value })} /></Field>
    </FormDialog>
  );
}
