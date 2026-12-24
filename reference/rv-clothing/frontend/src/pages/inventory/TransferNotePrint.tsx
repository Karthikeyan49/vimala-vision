import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { AlertTriangle } from "lucide-react";
import { PrintLayout, PrintShopHeader } from "@/components/PrintLayout";
import { CHALLAN_COPY_LABELS } from "@/hooks/useBusinessProfile";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { amountInWords } from "@/lib/amountInWords";
import { formatDate, formatDateTime, inr } from "@/lib/format";
import { qty } from "@/lib/units";

interface TransferPrintLocation {
  id: number;
  code: string;
  name: string;
  type: string;
  address: string | null;
  phone: string | null;
}

interface TransferPrintData {
  transfer: {
    id: number;
    transfer_no: string;
    status: string;
    priority: string;
    required_date: string | null;
    remarks: string | null;
    proof_note: string | null;
    transporter: string | null;
    vehicle_no: string | null;
    ewb_no: string | null;
    ewb_date: string | null;
    requested_by_name: string | null;
    dispatched_by_name: string | null;
    dispatched_at: string | null;
    received_by_name: string | null;
    received_at: string | null;
    created_at: string;
  };
  from: TransferPrintLocation | null;
  to: TransferPrintLocation | null;
  lines: {
    sku: string;
    label: string;
    lot_no: string;
    hsn: string | null;
    uom: string;
    qty: number;
    rate: number | null;
    value: number;
  }[];
  total_value: number;
  no_cost_lines: number;
  dispatched: boolean;
  eway: {
    threshold: number;
    over_threshold: boolean;
    ewb_no: string | null;
    ewb_date: string | null;
    missing: boolean;
  };
  business: {
    name: string;
    gstin: string;
    address: string;
    state_code: string;
    state: string;
  };
}

export default function TransferNotePrint() {
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<TransferPrintData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    api
      .get<TransferPrintData>(`/transfers/${id}/print`)
      .then((r) => setData(r.data))
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setLoading(false));
  }, [id]);

  const t = data?.transfer;

  return (
    <PrintLayout
      title={t ? `Stock Transfer Delivery Challan · ${t.transfer_no}` : "Stock Transfer Delivery Challan"}
      paper="A4"
      backTo={t ? `/inventory/transfers?open=${t.id}` : "/inventory/transfers"}
      loading={loading}
      error={error}
      copies={CHALLAN_COPY_LABELS}
    >
      {data && t && (
        <div className="space-y-4 text-xs">
          <PrintShopHeader heading="Delivery Challan · Stock Transfer (Own Locations)" />

          <p className="text-center text-[11px] text-muted-foreground">
            Issued under Rule 55 of the CGST Rules, 2017 — Inter-Location Movement Within Same GSTIN (Not a Sale)
          </p>

          {data.eway.missing && (
            <div className="flex items-center gap-2 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-amber-950">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
              <span>
                <strong>E-Way Bill Required:</strong> Consignment value ({inr(data.total_value)}) exceeds{" "}
                {inr(data.eway.threshold)} and no 12-digit E-Way Bill number is recorded yet.
              </span>
            </div>
          )}

          <div className="grid grid-cols-3 gap-4 border-y py-3">
            <div className="space-y-0.5">
              <p className="text-[10px] uppercase text-muted-foreground">From (Consignor Location)</p>
              <p className="text-sm font-semibold">{data.from?.name ?? "—"}</p>
              {data.from?.code && (
                <p className="font-mono text-[11px] text-muted-foreground">Code: {data.from.code}</p>
              )}
              {data.from?.address && (
                <p className="whitespace-pre-line text-muted-foreground">{data.from.address}</p>
              )}
              {data.from?.phone && <p className="text-muted-foreground">Ph: {data.from.phone}</p>}
              {data.business.gstin && (
                <p className="font-mono text-[11px]">GSTIN: {data.business.gstin}</p>
              )}
            </div>

            <div className="space-y-0.5 border-x px-4">
              <p className="text-[10px] uppercase text-muted-foreground">To (Consignee Location)</p>
              <p className="text-sm font-semibold">{data.to?.name ?? "—"}</p>
              {data.to?.code && (
                <p className="font-mono text-[11px] text-muted-foreground">Code: {data.to.code}</p>
              )}
              {data.to?.address && (
                <p className="whitespace-pre-line text-muted-foreground">{data.to.address}</p>
              )}
              {data.to?.phone && <p className="text-muted-foreground">Ph: {data.to.phone}</p>}
              {data.business.gstin && (
                <p className="font-mono text-[11px]">GSTIN: {data.business.gstin}</p>
              )}
            </div>

            <div className="space-y-0.5 text-right">
              <p>
                <span className="text-muted-foreground">Challan / Transfer No: </span>
                <span className="font-mono text-sm font-bold">{t.transfer_no}</span>
              </p>
              <p>
                <span className="text-muted-foreground">Date: </span>
                <span className="font-semibold">
                  {formatDate(t.dispatched_at ?? t.created_at)}
                </span>
              </p>
              <p>
                <span className="text-muted-foreground">Status: </span>
                <span className="font-semibold uppercase">{t.status.replace(/_/g, " ")}</span>
              </p>
              <p>
                <span className="text-muted-foreground">Transporter: </span>
                <span className="font-medium">{t.transporter || "—"}</span>
              </p>
              <p>
                <span className="text-muted-foreground">Vehicle No: </span>
                <span className="font-mono font-medium">{t.vehicle_no || "—"}</span>
              </p>
              <p>
                <span className="text-muted-foreground">E-Way Bill No: </span>
                <span className="font-mono font-semibold">
                  {data.eway.ewb_no || "—"}
                  {data.eway.ewb_date ? ` (${formatDate(data.eway.ewb_date)})` : ""}
                </span>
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
                <th className="px-2 py-1.5 text-right">
                  {data.dispatched ? "Dispatched Qty" : "Requested Qty"}
                </th>
                <th className="px-2 py-1.5 text-right">Avg Cost (₹)</th>
                <th className="px-2 py-1.5 text-right">Value (₹)</th>
              </tr>
            </thead>
            <tbody>
              {data.lines.map((l, idx) => (
                <tr key={idx} className="border-b">
                  <td className="px-2 py-1.5 font-mono text-muted-foreground">{idx + 1}</td>
                  <td className="px-2 py-1.5 font-mono">{l.sku}</td>
                  <td className="px-2 py-1.5">{l.label}</td>
                  <td className="px-2 py-1.5 font-mono">{l.hsn || "—"}</td>
                  <td className="px-2 py-1.5 font-mono">{l.lot_no || "—"}</td>
                  <td className="px-2 py-1.5 text-right font-medium tabular-nums">
                    {qty(l.qty, l.uom)}
                  </td>
                  <td className="px-2 py-1.5 text-right tabular-nums">
                    {l.rate !== null ? inr(l.rate) : "—"}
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
                  Consignment Value (at Weighted-Average Cost — No Tax Charged)
                </td>
                <td className="px-2 py-2 text-right tabular-nums">{inr(data.total_value)}</td>
              </tr>
            </tfoot>
          </table>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded border bg-muted/20 px-3 py-1.5">
            <div>
              <span className="text-muted-foreground">Consignment Value in Words: </span>
              <span className="font-medium">{amountInWords(data.total_value)}</span>
            </div>
            {t.remarks && (
              <div>
                <span className="text-muted-foreground">Remarks: </span>
                <span>{t.remarks}</span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-3 gap-6 pt-10 text-[11px]">
            <div>
              <div className="h-8" />
              <p className="border-t pt-1 font-medium">
                Dispatched By ({t.dispatched_by_name ?? data.from?.name ?? "Source"})
              </p>
              {t.dispatched_at && (
                <p className="text-[10px] text-muted-foreground">{formatDateTime(t.dispatched_at)}</p>
              )}
            </div>
            <div>
              <div className="h-8" />
              <p className="border-t pt-1 font-medium">
                Carrier / Driver ({t.transporter || t.vehicle_no || "Sign & Mobile"})
              </p>
            </div>
            <div className="text-right">
              <div className="h-8" />
              <p className="border-t pt-1 font-medium">
                Received By ({t.received_by_name ?? data.to?.name ?? "Destination"})
              </p>
              {t.received_at && (
                <p className="text-[10px] text-muted-foreground">{formatDateTime(t.received_at)}</p>
              )}
            </div>
          </div>
        </div>
      )}
    </PrintLayout>
  );
}
