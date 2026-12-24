import { useState } from "react";
import { useParams } from "react-router-dom";
import { PrintLayout, PrintShopHeader, PrintSignatory, type PrintPaper } from "@/components/PrintLayout";
import { SegmentedControl } from "@/components/forms";
import { useRecord } from "@/hooks/useRecord";
import { formatDate, formatQty, humanise, inr } from "@/lib/format";
import type { CostSheetDetail } from "./Costing";

/** Printable standard cost sheet (PR-07). */
export default function CostSheetPrint() {
  const { id } = useParams();
  const sheetId = id ? Number(id) : null;
  const [paper, setPaper] = useState<PrintPaper>("A4");
  const { data: s, loading, error } = useRecord<CostSheetDetail>("/cost-sheets", sheetId);

  return (
    <PrintLayout
      title={s ? `Cost sheet · ${s.sheet_no}` : "Cost sheet"}
      paper={paper}
      backTo={sheetId ? `/production/costing/${sheetId}` : "/production/costing"}
      loading={loading}
      error={error}
      actions={
        <SegmentedControl
          size="sm"
          fullWidth={false}
          ariaLabel="Paper size"
          value={paper}
          onChange={setPaper}
          options={[
            { value: "A4", label: "A4" },
            { value: "A5", label: "A5" },
          ]}
        />
      }
    >
      {s && (
        <div className="space-y-4 text-sm">
          <PrintShopHeader heading="Standard Cost Sheet">
            <p><strong>{s.sheet_no}</strong> · v{s.version} ({humanise(s.status)})</p>
            <p>Effective {formatDate(s.effective_from)}</p>
          </PrintShopHeader>

          <div className="grid grid-cols-2 gap-3 rounded border p-3 text-xs sm:grid-cols-3">
            <div>
              <p className="text-muted-foreground">Garment</p>
              <p className="font-semibold">{s.item_name} ({s.item_sku})</p>
            </div>
            <div>
              <p className="text-muted-foreground">Pattern</p>
              <p className="font-semibold">{s.pattern_name ? `${s.pattern_name}${s.pattern_code ? ` (${s.pattern_code})` : ""}` : "Any"}</p>
            </div>
            <div>
              <p className="text-muted-foreground">School</p>
              <p className="font-semibold">{s.school_name ?? "General"}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Size &amp; Batch</p>
              <p className="font-semibold">{s.size ?? "All sizes"} · {formatQty(s.batch_qty)} pcs</p>
            </div>
            <div>
              <p className="text-muted-foreground">Labour basis</p>
              <p className="font-semibold">{s.labour_mode === "in_house" ? "In-house (stage wages)" : "Outside job work"}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Selling / Margin</p>
              <p className="font-semibold">
                {s.selling_price !== null ? inr(s.selling_price) : "—"}
                {s.margin_pct !== null ? ` (${s.margin_pct}%)` : ""}
              </p>
            </div>
          </div>

          {s.warnings && s.warnings.length > 0 && (
            <div className="rounded border border-amber-500/40 bg-amber-50/40 px-3 py-2 text-xs">
              <p className="font-semibold">Notes on inputs:</p>
              <ul className="list-disc pl-4">
                {s.warnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            </div>
          )}

          <div className="overflow-x-auto print:overflow-visible">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b-2 border-foreground text-left">
                  <th className="py-1.5 pr-2">Component</th>
                  <th className="py-1.5 pr-2">Description</th>
                  <th className="py-1.5 pr-2 text-right">Qty</th>
                  <th className="py-1.5 pr-2 text-right">Rate</th>
                  <th className="py-1.5 text-right">Amount</th>
                </tr>
              </thead>
              <tbody>
                {s.lines.map((l, idx) => (
                  <tr key={l.id ?? idx} className="border-b">
                    <td className="py-1.5 pr-2 font-medium">{humanise(l.component)}</td>
                    <td className="py-1.5 pr-2">{l.description}</td>
                    <td className="py-1.5 pr-2 text-right tabular-nums">{formatQty(l.qty)}{l.uom ? ` ${l.uom}` : ""}</td>
                    <td className="py-1.5 pr-2 text-right tabular-nums">{inr(l.rate)}</td>
                    <td className="py-1.5 text-right font-medium tabular-nums">{inr(l.amount)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-foreground font-bold">
                  <td colSpan={4} className="py-2 pr-2 text-right">Total standard cost / piece</td>
                  <td className="py-2 text-right tabular-nums">{inr(s.total_cost)}</td>
                </tr>
              </tfoot>
            </table>
          </div>

          <div className="grid grid-cols-2 gap-2 rounded border p-3 text-xs sm:grid-cols-4">
            <div><span className="text-muted-foreground">Fabric:</span> <strong>{inr(s.fabric_cost)}</strong></div>
            <div><span className="text-muted-foreground">Trims:</span> <strong>{inr(s.trim_cost)}</strong></div>
            <div>
              <span className="text-muted-foreground">{s.labour_mode === "in_house" ? "Stage wages:" : "Job charge:"}</span>{" "}
              <strong>{inr(s.job_cost)}</strong>
            </div>
            <div><span className="text-muted-foreground">Waste ({s.component_wastage ? "by fabric" : `${s.wastage_pct}%`}):</span> <strong>{inr(s.wastage_cost)}</strong></div>
            <div><span className="text-muted-foreground">Overhead ({s.overhead_pct}%):</span> <strong>{inr(s.overhead_cost)}</strong></div>
            <div><span className="text-muted-foreground">Other:</span> <strong>{inr(s.other_cost)}</strong></div>
            <div><span className="text-muted-foreground">Selling price:</span> <strong>{s.selling_price !== null ? inr(s.selling_price) : "—"}</strong></div>
            <div>
              <span className="text-muted-foreground">Margin:</span>{" "}
              <strong>{s.margin_amount !== null ? `${inr(s.margin_amount)} (${s.margin_pct ?? 0}%)` : "—"}</strong>
            </div>
          </div>

          {s.notes && (
            <p className="text-xs"><span className="font-semibold">Notes:</span> {s.notes}</p>
          )}

          <PrintSignatory className="pt-4" />
        </div>
      )}
    </PrintLayout>
  );
}
