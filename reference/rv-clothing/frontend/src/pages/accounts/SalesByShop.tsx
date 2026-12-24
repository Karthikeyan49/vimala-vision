import { useEffect, useState } from "react";
import { Download, FileSpreadsheet } from "lucide-react";
import { toast } from "sonner";
import { FigureRow } from "@/components/erp/FigureRow";
import { SortableHeader } from "@/components/SortableHeader";
import { Button } from "@/components/ui/button";
import { useClientSort } from "@/hooks/useClientSort";
import { ListSortControl } from "@/components/raymond/ListSortControl";
import { api } from "@/lib/api/admin";
import { apiBlob } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { downloadXlsx, type ExportColumn } from "@/lib/exportCsv";
import { formatDate, inr } from "@/lib/format";
import { qty } from "@/lib/units";

interface SheetRow {
  kind: "b2b" | "consumer";
  date: string | null;
  doc_no: string | null;
  buyer: string;
  gstin: string;
  description: string;
  hsn: string;
  uom: string;
  rate: number;
  qty: number;
  taxable: number;
  sgst: number;
  cgst: number;
  igst: number;
  total: number;
  note: boolean;
}
interface Totals { taxable: number; sgst: number; cgst: number; igst: number; total: number }
interface Shop { location_id: number | null; location: string; rows: SheetRow[]; totals: Totals }
interface SalesByShopData { month: string; business: string; shops: Shop[]; totals: Totals }

/** A row of the Excel file: a sheet row with its shop, or a shop's total line. */
type FileRow = SheetRow & { shop: string; isTotal?: boolean };

const FILE_COLUMNS: ExportColumn<FileRow>[] = [
  { key: "shop", label: "Shop", value: (r) => (r.isTotal ? `${r.shop} total` : r.shop) },
  { key: "date", label: "Date", value: (r) => (r.date ? formatDate(r.date) : "") },
  { key: "doc_no", label: "Inv. No", value: (r) => r.doc_no ?? "" },
  { key: "buyer", label: "Name of the buyer", value: (r) => (r.isTotal ? "" : r.buyer) },
  { key: "gstin", label: "Buyer GSTIN", value: (r) => r.gstin },
  { key: "description", label: "Description", value: (r) => (r.isTotal ? "" : r.description) },
  { key: "hsn", label: "HSN code", value: (r) => r.hsn },
  { key: "qty", label: "Qty", value: (r) => (r.isTotal ? "" : r.qty) },
  { key: "taxable", label: "Value", value: (r) => r.taxable },
  { key: "rate", label: "Rate of tax %", value: (r) => (r.isTotal ? "" : r.rate) },
  { key: "sgst", label: "SGST", value: (r) => r.sgst },
  { key: "cgst", label: "CGST", value: (r) => r.cgst },
  { key: "igst", label: "IGST", value: (r) => r.igst },
  { key: "total", label: "Total", value: (r) => r.total },
];

/**
 * AC-09 "Sales by shop": the month's sales sheet each shop gives the auditor (meeting 3, 14 Nov 2026 —
 * the Excel "Details of sales during the month", one table per shop). A registered buyer's invoice keeps
 * its own row; counter and other consumer sales are one "Consumer sales" row per kind, HSN and GST rate.
 */
export function SalesByShop({ month }: { month: string }) {
  const [data, setData] = useState<SalesByShopData | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let live = true;
    setLoading(true);
    api.get<SalesByShopData>("/gst/sales-by-shop", { month })
      .then((r) => { if (live) setData(r.data); })
      .catch((e) => toast.error(errorMessage(e)))
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [month]);

  const downloadCsv = async () => {
    try {
      const blob = await apiBlob(`/gst/sales-by-shop?month=${encodeURIComponent(month)}&format=csv`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `sales-by-shop-${month}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const downloadExcel = () => {
    if (!data) return;
    const rows: FileRow[] = data.shops.flatMap((s) => [
      ...s.rows.map((r) => ({ ...r, shop: s.location })),
      { ...s.totals, shop: s.location, isTotal: true, kind: "consumer" as const, date: null, doc_no: null, buyer: "", gstin: "", description: "", hsn: "", uom: "", rate: 0, qty: 0, note: false },
    ]);
    downloadXlsx(`sales-by-shop-${month}`, `Sales ${month}`, FILE_COLUMNS, rows);
  };

  if (loading && !data) return <p className="p-4 text-sm text-muted-foreground">Loading the sales sheet…</p>;
  if (!data) return null;

  return (
    <div className="space-y-5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <p className="text-sm text-muted-foreground">
          Sales of {data.month} for each shop, as given to the auditor. Returns and credit notes are already taken off.
        </p>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" disabled={!data.shops.length} onClick={downloadExcel}><FileSpreadsheet className="mr-1.5 h-3.5 w-3.5" /> Excel</Button>
          <Button size="sm" variant="outline" disabled={!data.shops.length} onClick={() => void downloadCsv()}><Download className="mr-1.5 h-3.5 w-3.5" /> CSV</Button>
        </div>
      </div>

      <FigureRow items={[
        { label: "Value", value: inr(data.totals.taxable) },
        { label: "SGST", value: inr(data.totals.sgst) },
        { label: "CGST", value: inr(data.totals.cgst) },
        { label: "IGST", value: inr(data.totals.igst) },
        { label: "Total", value: inr(data.totals.total) },
      ]} />

      {!data.shops.length && <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">No sales in {data.month}.</p>}

      {data.shops.map((s) => (
        <section key={s.location_id ?? "none"} className="space-y-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold">{data.business ? `${data.business} · ` : ""}{s.location}</h3>
            <p className="text-xs text-muted-foreground">
              Value <strong className="tabular-nums">{inr(s.totals.taxable)}</strong> · tax{" "}
              <strong className="tabular-nums">{inr(s.totals.sgst + s.totals.cgst + s.totals.igst)}</strong> · total{" "}
              <strong className="tabular-nums">{inr(s.totals.total)}</strong>
            </p>
          </div>
          <ShopSalesTable shop={s} />
        </section>
      ))}
    </div>
  );
}

function ShopSalesTable({ shop }: { shop: Shop }) {
  const { rows: sortedRows, sort, dir, toggleSort, setOrder } = useClientSort(shop.rows, {
    defaultSort: "date",
    defaultDir: "desc",
  });
  return (
    <div className="space-y-2">
      {shop.rows.length > 1 && (
        <div className="flex justify-end">
          <ListSortControl columns={[{ label: "Date", sortKey: "date" }, { label: "Inv. No", sortKey: "doc_no" }, { label: "Value", sortKey: "taxable", align: "right" }]} sort={sort ?? ""} dir={dir} onSort={setOrder} />
        </div>
      )}
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full text-sm">
        <thead className="bg-muted/50">
          <tr>
            <SortableHeader label="Date" sortKey="date" activeSort={sort} dir={dir} onSort={toggleSort} className="whitespace-nowrap px-3 py-2" />
            <SortableHeader label="Inv. No" sortKey="doc_no" activeSort={sort} dir={dir} onSort={toggleSort} className="whitespace-nowrap px-3 py-2" />
            <SortableHeader label="Name of the buyer" className="whitespace-nowrap px-3 py-2" />
            <SortableHeader label="Buyer GSTIN" className="whitespace-nowrap px-3 py-2" />
            <SortableHeader label="Description" className="whitespace-nowrap px-3 py-2" />
            <SortableHeader label="HSN" className="whitespace-nowrap px-3 py-2" />
            <SortableHeader label="Qty" align="right" className="whitespace-nowrap px-3 py-2" />
            <SortableHeader label="Value" sortKey="taxable" align="right" activeSort={sort} dir={dir} onSort={toggleSort} className="whitespace-nowrap px-3 py-2" />
            <SortableHeader label="Rate %" align="right" className="whitespace-nowrap px-3 py-2" />
            <SortableHeader label="SGST" align="right" className="whitespace-nowrap px-3 py-2" />
            <SortableHeader label="CGST" align="right" className="whitespace-nowrap px-3 py-2" />
            <SortableHeader label="IGST" align="right" className="whitespace-nowrap px-3 py-2" />
            <SortableHeader label="Total" sortKey="total" align="right" activeSort={sort} dir={dir} onSort={toggleSort} className="whitespace-nowrap px-3 py-2" />
          </tr>
        </thead>
        <tbody>
          {sortedRows.map((r, i) => (
            <tr key={i} className="border-t">
              <td className="px-3 py-2 align-top">{r.date ? formatDate(r.date) : ""}</td>
              <td className="px-3 py-2 align-top">{r.doc_no ? <span className="whitespace-nowrap font-mono text-xs">{r.doc_no}</span> : ""}</td>
              <td className="px-3 py-2 align-top">
                <span className={r.kind === "consumer" ? "font-medium" : undefined}>
                  {r.buyer}
                  {r.note ? " (note)" : ""}
                </span>
              </td>
              <td className="px-3 py-2 align-top">{r.gstin ? <span className="font-mono text-xs">{r.gstin}</span> : ""}</td>
              <td className="px-3 py-2 align-top">{r.description}</td>
              <td className="px-3 py-2 align-top"><span className="font-mono text-xs">{r.hsn || "—"}</span></td>
              <td className="px-3 py-2 align-top text-right tabular-nums"><span className="whitespace-nowrap">{qty(r.qty, r.uom)}</span></td>
              <td className="px-3 py-2 align-top text-right tabular-nums"><span className="whitespace-nowrap font-medium">{inr(r.taxable)}</span></td>
              <td className="px-3 py-2 align-top text-right tabular-nums">{`${r.rate}%`}</td>
              <td className="px-3 py-2 align-top text-right tabular-nums"><span className="whitespace-nowrap">{inr(r.sgst)}</span></td>
              <td className="px-3 py-2 align-top text-right tabular-nums"><span className="whitespace-nowrap">{inr(r.cgst)}</span></td>
              <td className="px-3 py-2 align-top text-right tabular-nums"><span className="whitespace-nowrap">{inr(r.igst)}</span></td>
              <td className="px-3 py-2 align-top text-right tabular-nums"><span className="whitespace-nowrap font-semibold">{inr(r.total)}</span></td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t bg-muted/30">
            <td className="px-3 py-2 align-top"><strong>Total</strong></td>
            <td className="px-3 py-2 align-top" colSpan={6} />
            <td className="px-3 py-2 align-top text-right tabular-nums"><span className="whitespace-nowrap font-medium">{inr(shop.totals.taxable)}</span></td>
            <td className="px-3 py-2 align-top" />
            <td className="px-3 py-2 align-top text-right tabular-nums"><span className="whitespace-nowrap">{inr(shop.totals.sgst)}</span></td>
            <td className="px-3 py-2 align-top text-right tabular-nums"><span className="whitespace-nowrap">{inr(shop.totals.cgst)}</span></td>
            <td className="px-3 py-2 align-top text-right tabular-nums"><span className="whitespace-nowrap">{inr(shop.totals.igst)}</span></td>
            <td className="px-3 py-2 align-top text-right tabular-nums"><span className="whitespace-nowrap font-semibold">{inr(shop.totals.total)}</span></td>
          </tr>
        </tfoot>
      </table>
    </div>
    </div>
  );
}
