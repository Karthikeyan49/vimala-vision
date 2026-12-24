import { useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { PrintLayout, PrintShopHeader } from "@/components/PrintLayout";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, formatDateTime, inr } from "@/lib/format";
import { qty } from "@/lib/units";

interface CountSheetLine {
  id: number;
  sku: string;
  label: string;
  uom: string;
  lot_no: string;
  bin_code: string | null;
  barcode: string | null;
  book_qty: number | null;
  book_qty_at_start: number | null;
  counted_qty: number | null;
  variance: number | null;
  unit_cost: number | null;
  variance_value: number | null;
  status: string;
  flagged: boolean;
  extra: boolean;
}

interface CountPrintData {
  count: {
    id: number;
    count_no: string;
    location_id: number;
    location_name: string;
    scope: string;
    category: string | null;
    blind: boolean;
    status: string;
    notes: string | null;
    created_by_name: string | null;
    started_at: string | null;
    review_at: string | null;
    approval?: { request_no: string; status: string; decided_by_name: string | null } | null;
    posted_at: string | null;
    created_at: string;
    progress: {
      lines: number;
      counted: number;
      with_variance: number | null;
      no_cost: number | null;
      excess_value: number | null;
      short_value: number | null;
      net_value: number | null;
    };
  };
  location: {
    id: number;
    code: string;
    name: string;
    type: string;
    address: string | null;
    phone: string | null;
  } | null;
  lines: CountSheetLine[];
  blind: boolean;
  printed_at: string;
  printed_by: string | null;
}

export default function CountSheetPrint() {
  const { id } = useParams<{ id: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const isVarianceReport = searchParams.get("variance") === "1";
  const blindParam = searchParams.get("blind");

  const [data, setData] = useState<CountPrintData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    setError(null);
    const params: Record<string, string | number> = {};
    if (isVarianceReport) {
      params.blind = 0;
    } else if (blindParam !== null) {
      params.blind = blindParam === "1" || blindParam === "true" ? 1 : 0;
    }
    api
      .get<CountPrintData>(`/stock/counts/${id}/print`, params)
      .then((r) => setData(r.data))
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setLoading(false));
  }, [id, isVarianceReport, blindParam]);

  const toggleMode = (nextVariance: boolean) => {
    const next = new URLSearchParams(searchParams);
    if (nextVariance) {
      next.set("variance", "1");
      next.delete("blind");
    } else {
      next.delete("variance");
    }
    setSearchParams(next, { replace: true });
  };

  const toggleBlind = () => {
    const next = new URLSearchParams(searchParams);
    next.delete("variance");
    next.set("blind", data?.blind ? "0" : "1");
    setSearchParams(next, { replace: true });
  };

  const c = data?.count;
  const heading = isVarianceReport
    ? "Stock Count Variance Report"
    : data?.blind
      ? "Physical Stock Count Sheet (Blind)"
      : "Physical Stock Count Sheet";

  const displayLines = data
    ? isVarianceReport
      ? [...data.lines].sort(
          (a, b) => Math.abs(b.variance_value ?? 0) - Math.abs(a.variance_value ?? 0),
        )
      : data.lines
    : [];

  return (
    <PrintLayout
      title={c ? `${heading} · ${c.count_no}` : heading}
      paper="A4"
      backTo={c ? `/inventory/counts?open=${c.id}` : "/inventory/counts"}
      loading={loading}
      error={error}
      actions={
        data && (
          <div className="flex items-center gap-1.5">
            {!isVarianceReport && (
              <Button size="sm" variant="outline" onClick={toggleBlind}>
                {data.blind ? "Show book qty" : "Blind sheet"}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={() => toggleMode(!isVarianceReport)}
            >
              {isVarianceReport ? "Count sheet" : "Variance report"}
            </Button>
          </div>
        )
      }
    >
      {data && c && (
        <div className="space-y-4 text-xs">
          <PrintShopHeader heading={heading} />

          <div className="grid grid-cols-2 gap-4 border-b pb-3">
            <div className="space-y-0.5">
              <p className="text-[10px] uppercase text-muted-foreground">Count Location</p>
              <p className="text-sm font-semibold">{data.location?.name ?? c.location_name}</p>
              {data.location?.address && (
                <p className="whitespace-pre-line text-muted-foreground">{data.location.address}</p>
              )}
              <p className="text-muted-foreground">
                Scope: <span className="font-medium text-foreground">{c.scope}</span>
                {c.category ? ` (${c.category})` : ""} · Mode:{" "}
                <span className="font-medium text-foreground">
                  {c.blind ? "Blind count" : "Guided count"}
                </span>
              </p>
              {c.notes && <p className="text-muted-foreground">Notes: {c.notes}</p>}
            </div>
            <div className="space-y-0.5 text-right">
              <p>
                <span className="text-muted-foreground">Count No: </span>
                <span className="font-mono text-sm font-bold">{c.count_no}</span>
              </p>
              <p>
                <span className="text-muted-foreground">Status: </span>
                <span className="font-semibold uppercase">{c.status.replace(/_/g, " ")}</span>
              </p>
              <p>
                <span className="text-muted-foreground">Created: </span>
                <span>{formatDate(c.created_at)}</span>
                {c.created_by_name ? ` by ${c.created_by_name}` : ""}
              </p>
              <p>
                <span className="text-muted-foreground">Printed: </span>
                <span>{formatDateTime(data.printed_at)}</span>
              </p>
            </div>
          </div>

          {isVarianceReport && !data.blind && (
            <div className="grid grid-cols-2 gap-3 rounded border bg-muted/20 p-2.5 sm:grid-cols-4 print:grid-cols-4">
              <div>
                <p className="text-[10px] uppercase text-muted-foreground">Lines Counted</p>
                <p className="text-sm font-semibold tabular-nums">
                  {c.progress.counted} / {c.progress.lines} ({c.progress.with_variance} variances)
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase text-muted-foreground">Surplus (+)</p>
                <p className="text-sm font-semibold text-emerald-700 tabular-nums">
                  {inr(c.progress.excess_value)}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase text-muted-foreground">Shortage (−)</p>
                <p className="text-sm font-semibold text-red-700 tabular-nums">
                  {inr(c.progress.short_value)}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase text-muted-foreground">Net Variance</p>
                <p className="text-sm font-bold tabular-nums">{inr(c.progress.net_value)}</p>
              </div>
              {!!c.progress.no_cost && <p className="col-span-full text-amber-800">{c.progress.no_cost} variance line(s) have unknown cost and are excluded from the value totals.</p>}
            </div>
          )}
          {isVarianceReport && data.blind && <p className="text-sm text-muted-foreground">Variance details are hidden during blind counting.</p>}
          {isVarianceReport && !data.blind && c.approval && (
            <p className="text-muted-foreground">
              Approval {c.approval.request_no} · {c.approval.status.replace(/_/g, " ")}{c.approval.decided_by_name ? ` · ${c.approval.decided_by_name}` : ""}
            </p>
          )}

          <table className="w-full border-collapse">
            <thead>
              <tr className="border-y bg-muted/40 text-left">
                <th className="px-2 py-1.5 w-8">#</th>
                <th className="px-2 py-1.5">Bin</th>
                <th className="px-2 py-1.5">SKU / Barcode</th>
                <th className="px-2 py-1.5">Item / Variant</th>
                <th className="px-2 py-1.5">Lot</th>
                {!data.blind && <th className="px-2 py-1.5 text-right">Book Qty</th>}
                <th className="px-2 py-1.5 text-right">Counted Qty</th>
                {isVarianceReport && (
                  <>
                    <th className="px-2 py-1.5 text-right">Variance</th>
                    <th className="px-2 py-1.5 text-right">Avg Cost</th>
                    <th className="px-2 py-1.5 text-right">Variance Value</th>
                  </>
                )}
                {!isVarianceReport && <th className="px-2 py-1.5 w-28">Remarks / Sign</th>}
              </tr>
            </thead>
            <tbody>
              {displayLines.map((ln, idx) => {
                const hasVar = ln.variance !== null && Math.abs(ln.variance) > 0.0005;
                return (
                  <tr
                    key={ln.id}
                    className={`border-b ${
                      isVarianceReport && hasVar ? "bg-amber-50/40 font-medium" : ""
                    }`}
                  >
                    <td className="px-2 py-1.5 font-mono text-muted-foreground">{idx + 1}</td>
                    <td className="px-2 py-1.5 font-mono">{ln.bin_code || "—"}</td>
                    <td className="px-2 py-1.5 font-mono">
                      {ln.sku}
                      {ln.barcode ? (
                        <span className="block text-[10px] text-muted-foreground">{ln.barcode}</span>
                      ) : null}
                    </td>
                    <td className="px-2 py-1.5">
                      {ln.label}
                      {ln.extra && (
                        <span className="ml-1 rounded border px-1 text-[10px] uppercase">Extra</span>
                      )}
                    </td>
                    <td className="px-2 py-1.5 font-mono">{ln.lot_no || "—"}</td>
                    {!data.blind && (
                      <td className="px-2 py-1.5 text-right tabular-nums">
                        {ln.book_qty !== null ? qty(ln.book_qty, ln.uom) : "—"}
                      </td>
                    )}
                    <td className="px-2 py-1.5 text-right tabular-nums">
                      {ln.counted_qty !== null ? (
                        qty(ln.counted_qty, ln.uom)
                      ) : (
                        <span className="inline-block w-20 border-b border-dashed border-foreground/40">
                          &nbsp;
                        </span>
                      )}
                    </td>
                    {isVarianceReport && (
                      <>
                        <td
                          className={`px-2 py-1.5 text-right tabular-nums ${
                            (ln.variance ?? 0) < 0
                              ? "text-red-700"
                              : (ln.variance ?? 0) > 0
                                ? "text-emerald-700"
                                : ""
                          }`}
                        >
                          {ln.variance !== null
                            ? `${ln.variance > 0 ? "+" : ""}${qty(ln.variance, ln.uom)}`
                            : "Uncounted"}
                        </td>
                        <td className="px-2 py-1.5 text-right tabular-nums">
                          {ln.unit_cost !== null ? inr(ln.unit_cost) : "—"}
                        </td>
                        <td
                          className={`px-2 py-1.5 text-right tabular-nums ${
                            (ln.variance_value ?? 0) < 0
                              ? "text-red-700"
                              : (ln.variance_value ?? 0) > 0
                                ? "text-emerald-700"
                                : ""
                          }`}
                        >
                          {ln.variance && ln.unit_cost === null ? "Unknown cost" : ln.variance_value !== null ? inr(ln.variance_value) : "—"}
                        </td>
                      </>
                    )}
                    {!isVarianceReport && (
                      <td className="px-2 py-1.5">
                        <span className="inline-block w-full border-b border-dashed border-foreground/30">
                          &nbsp;
                        </span>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>

          <div className="grid grid-cols-3 gap-6 pt-10 text-[11px]">
            <div>
              <div className="h-8" />
              <p className="border-t pt-1 font-medium">Counted By (Name & Sign)</p>
            </div>
            <div>
              <div className="h-8" />
              <p className="border-t pt-1 font-medium">Verified By (Floor Supervisor)</p>
            </div>
            <div className="text-right">
              <div className="h-8" />
              <p className="border-t pt-1 font-medium">Approved By (Store Manager)</p>
            </div>
          </div>
        </div>
      )}
    </PrintLayout>
  );
}
