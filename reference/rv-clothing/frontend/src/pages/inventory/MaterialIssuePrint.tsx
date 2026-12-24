import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { PrintLayout, PrintShopHeader } from "@/components/PrintLayout";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { amountInWords } from "@/lib/amountInWords";
import { formatDate, formatDateTime, inr } from "@/lib/format";
import { qty } from "@/lib/units";

interface MaterialIssuePrintData {
  id: number;
  issue_no: string;
  issue_date: string;
  location_id: number;
  location_name: string;
  location_address: string | null;
  location_phone: string | null;
  purpose: string;
  reason_code: string | null;
  reason_label: string | null;
  issued_to: string | null;
  notes: string | null;
  allocation?: string | null;
  total_value: number;
  status: "posted" | "cancelled";
  cancel_reason: string | null;
  created_by_name: string | null;
  created_at: string;
  lines: {
    id: number;
    variant_id: number;
    variant_sku: string;
    size: string | null;
    item_name: string;
    uom: string;
    hsn_code: string | null;
    lot_no: string;
    qty: number;
    unit_cost: number | null;
    value: number;
  }[];
}

const PURPOSE_LABELS: Record<string, string> = {
  consumable: "Consumables",
  packing: "Packing Material",
  sample: "Sample / Swatch",
  display: "Shop Display",
  internal_use: "Internal Use",
  wastage: "Wastage / Spoilage",
  other: "Other",
};

export default function MaterialIssuePrint() {
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<MaterialIssuePrintData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    api
      .get<MaterialIssuePrintData>(`/stock/material-issues/${id}`)
      .then((r) => setData(r.data))
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setLoading(false));
  }, [id]);

  return (
    <PrintLayout
      title={data ? `Material Issue · ${data.issue_no}` : "Material Issue Slip"}
      paper="A5"
      orientation="landscape"
      backTo="/inventory/stock?tab=issues"
      loading={loading}
      error={error}
    >
      {data && (
        <div className="space-y-4 text-xs">
          <PrintShopHeader heading="Material Issue Slip (Internal)" />

          {data.status === "cancelled" && (
            <div className="rounded border border-red-300 bg-red-50 px-3 py-1.5 text-center font-semibold uppercase text-red-700">
              Cancelled — {data.cancel_reason || "Stock restored"}
            </div>
          )}

          <div className="grid grid-cols-2 gap-4 border-b pb-3">
            <div className="space-y-0.5">
              <p className="text-[10px] uppercase text-muted-foreground">Issued From</p>
              <p className="text-sm font-semibold">{data.location_name}</p>
              {data.location_address && (
                <p className="whitespace-pre-line text-muted-foreground">{data.location_address}</p>
              )}
              {data.issued_to && (
                <p className="pt-1">
                  <span className="text-muted-foreground">Issued To: </span>
                  <span className="font-semibold">{data.issued_to}</span>
                </p>
              )}
            </div>
            <div className="space-y-0.5 text-right">
              <p>
                <span className="text-muted-foreground">Issue No: </span>
                <span className="font-mono text-sm font-bold">{data.issue_no}</span>
              </p>
              <p>
                <span className="text-muted-foreground">Issue Date: </span>
                <span className="font-semibold">{formatDate(data.issue_date)}</span>
              </p>
              <p>
                <span className="text-muted-foreground">Purpose: </span>
                <span className="font-medium">{PURPOSE_LABELS[data.purpose] ?? data.purpose}</span>
              </p>
              <p>
                <span className="text-muted-foreground">Reason Code: </span>
                <span>{data.reason_label ?? data.reason_code ?? "—"}</span>
              </p>
            </div>
          </div>

          <table className="w-full border-collapse">
            <thead>
              <tr className="border-y bg-muted/40 text-left">
                <th className="w-8 px-2 py-1.5">#</th>
                <th className="px-2 py-1.5">SKU</th>
                <th className="px-2 py-1.5">Item Description</th>
                <th className="px-2 py-1.5">HSN</th>
                <th className="px-2 py-1.5">Lot / Roll</th>
                <th className="px-2 py-1.5 text-right">Qty</th>
                <th className="px-2 py-1.5 text-right">Avg Cost (₹)</th>
                <th className="px-2 py-1.5 text-right">Value (₹)</th>
              </tr>
            </thead>
            <tbody>
              {data.lines.map((l, idx) => (
                <tr key={l.id} className="border-b">
                  <td className="px-2 py-1.5 font-mono text-muted-foreground">{idx + 1}</td>
                  <td className="px-2 py-1.5 font-mono">{l.variant_sku}</td>
                  <td className="px-2 py-1.5">
                    {l.item_name}
                    {l.size ? ` · ${l.size}` : ""}
                  </td>
                  <td className="px-2 py-1.5 font-mono">{l.hsn_code || "—"}</td>
                  <td className="px-2 py-1.5 font-mono">{l.lot_no || "—"}</td>
                  <td className="px-2 py-1.5 text-right font-medium tabular-nums">
                    {qty(l.qty, l.uom)}
                  </td>
                  <td className="px-2 py-1.5 text-right tabular-nums">
                    {l.unit_cost !== null ? inr(l.unit_cost) : "—"}
                  </td>
                  <td className="px-2 py-1.5 text-right font-medium tabular-nums">
                    {inr(l.value)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 bg-muted/20 font-semibold">
                <td colSpan={7} className="px-2 py-2 text-right">
                  Total Value (at Weighted-Average Cost)
                </td>
                <td className="px-2 py-2 text-right tabular-nums">{inr(data.total_value)}</td>
              </tr>
            </tfoot>
          </table>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded border bg-muted/20 px-3 py-1.5">
            <div>
              <span className="text-muted-foreground">Amount in Words: </span>
              <span className="font-medium">{amountInWords(data.total_value)}</span>
            </div>
            {data.notes && (
              <div>
                <span className="text-muted-foreground">Notes: </span>
                <span>{data.notes}</span>
              </div>
            )}
            {data.allocation && <div><span className="text-muted-foreground">Allocation </span><span>{data.allocation}</span></div>}
          </div>

          <div className="grid grid-cols-3 gap-6 pt-8 text-[11px]">
            <div>
              <div className="h-8" />
              <p className="border-t pt-1 font-medium">
                Issued By ({data.created_by_name ?? "Storekeeper"})
              </p>
              <p className="text-[10px] text-muted-foreground">{formatDateTime(data.created_at)}</p>
            </div>
            <div>
              <div className="h-8" />
              <p className="border-t pt-1 font-medium">
                Received By ({data.issued_to || "Recipient Sign"})
              </p>
            </div>
            <div className="text-right">
              <div className="h-8" />
              <p className="border-t pt-1 font-medium">Authorised Signatory</p>
            </div>
          </div>
        </div>
      )}
    </PrintLayout>
  );
}
