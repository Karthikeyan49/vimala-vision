/* eslint-disable react-refresh/only-export-components -- the lines, their blank and what is sent to the server belong together */
import { NumberStepper } from "@/components/forms";
import { RecordPicker } from "@/components/erp/Pickers";
import { LineEditor } from "@/components/erp/LineEditor";
import { Checkbox } from "@/components/ui/checkbox";
import { formatQty } from "@/lib/format";

/** One item with its quantity. An ONT or router is its own line, with its MAC. */
export interface ItemLine { product_id: number | null; name: string; unit: string; serialised: boolean; qty: string; machine_id: number | null; mac: string }
export const blankItem = (): ItemLine => ({ product_id: null, name: "", unit: "", serialised: false, qty: "1", machine_id: null, mac: "" });
export const itemsBody = (lines: ItemLine[]) => lines.filter((l) => l.product_id).map((l) => ({ product_id: l.product_id, qty: Number(l.qty) || 0, machine_id: l.machine_id }));

/** Two ONTs asked for become two lines, so each gets its own MAC. */
export const splitUnits = (lines: ItemLine[]) => lines.flatMap((l) => (l.serialised && !l.machine_id && Number(l.qty) > 1 ? Array.from({ length: Math.min(50, Math.round(Number(l.qty))) }, () => ({ ...l, qty: "1" })) : [l]));

/** `units`: choose the MAC of every ONT and router (giving out). Left out: only how many (asking). */
export function ItemLines({ lines, onChange, units = false, counted = false, addLabel = "Add item" }: { lines: ItemLine[]; onChange: (l: ItemLine[]) => void; units?: boolean; /** Only items that are counted: an ONT is given by the store first. */ counted?: boolean; addLabel?: string }) {
  return (
    <LineEditor<ItemLine> lines={lines} onChange={onChange} blank={blankItem} addLabel={addLabel} minRows={counted ? 0 : 1} columns={[
      { label: "Item", render: (l, up) => <RecordPicker kind="item" params={counted ? { counted: 1 } : undefined} value={l.product_id} selected={l.product_id ? { value: String(l.product_id), label: l.name } : null} placeholder="Choose an item" onChange={(o) => up(o ? { product_id: Number(o.value), name: o.label, unit: o.unit ?? "", serialised: !!o.serialised, qty: o.serialised && units ? "1" : l.qty, machine_id: null, mac: "" } : blankItem())} /> },
      ...(units ? [{ label: "MAC", width: "w-52", render: (l: ItemLine, up: (p: Partial<ItemLine>) => void) => l.serialised
        ? <RecordPicker kind="unit" params={{ product_id: l.product_id }} value={l.machine_id} selected={l.machine_id ? { value: String(l.machine_id), label: l.mac } : null} placeholder="Choose the MAC" onChange={(o) => up({ machine_id: o ? Number(o.value) : null, mac: o?.label ?? "" })} />
        : <span className="block py-2 text-sm text-muted-foreground">Not needed</span> }] : []),
      { label: "Quantity", width: "w-36", render: (l, up) => (units && l.serialised ? <span className="block py-2 text-sm">1 {l.unit}</span> : <NumberStepper value={l.qty} onChange={(qty) => up({ qty })} uom={l.unit || null} allowDecimal={/met|km|kg/i.test(l.unit)} min={0} />) },
    ]} />
  );
}

export interface Held { product_id: number; name: string; unit: string; serialised: boolean; qty: number; machine_id: number | null; make: string; mac: string }
export type Used = Record<string, string>;
const keyOf = (h: Held) => (h.machine_id ? `m${h.machine_id}` : `p${h.product_id}`);
export const usedBody = (held: Held[], used: Used) => held.filter((h) => Number(used[keyOf(h)]) > 0).map((h) => ({ product_id: h.product_id, qty: Number(used[keyOf(h)]), machine_id: h.machine_id }));
/** The ONT that was ticked: its make and MAC go on the record by themselves. */
export const usedOnt = (held: Held[], used: Used) => held.find((h) => h.machine_id && Number(used[keyOf(h)]) > 0) ?? null;

/** What the staff have with them: tick what was used, and how much. */
export function HeldLines({ held, used, onChange }: { held: Held[]; used: Used; onChange: (u: Used) => void }) {
  if (!held.length) return <p className="text-sm text-muted-foreground">The staff have no items in their name.</p>;
  return (
    <ul className="divide-y rounded-lg border">
      {held.map((h) => {
        const key = keyOf(h); const on = Number(used[key]) > 0; const id = `held-${key}`;
        return (
          <li key={key} className="flex flex-wrap items-center gap-3 px-3 py-2">
            <Checkbox id={id} checked={on} onCheckedChange={(v) => onChange({ ...used, [key]: v ? "1" : "" })} />
            <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer py-1 text-sm"><span className="font-medium">{h.name}</span><span className="block text-xs text-muted-foreground">{h.machine_id ? [h.make, h.mac].filter(Boolean).join(" ") : `Has ${formatQty(h.qty)} ${h.unit}`}</span></label>
            {on && !h.machine_id && <NumberStepper className="w-36" aria-label={`Quantity of ${h.name}`} value={used[key]} onChange={(v) => onChange({ ...used, [key]: v })} uom={h.unit} allowDecimal={/met|km|kg/i.test(h.unit)} min={0} />}
          </li>
        );
      })}
    </ul>
  );
}
