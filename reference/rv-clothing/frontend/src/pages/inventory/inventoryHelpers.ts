import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";

/**
 * Parse a scanner / keyboard input string for Stock Count (IN-06).
 * Supports "3*BARCODE" (or "2.5*ROLL-01") quantity prefix like the POS, or plain "BARCODE" (qty = 1).
 */
export function parseScanInput(raw: string): { qty: number; code: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = /^(\d+(?:\.\d+)?)\s*\*\s*(.*)$/.exec(trimmed);
  if (match) {
    const qty = Number(match[1]);
    const code = match[2].trim();
    if (!Number.isFinite(qty) || qty <= 0 || !code) return null;
    return { qty, code };
  }
  return { qty: 1, code: trimmed };
}

export interface OpeningGridRow {
  sku: string;
  barcode: string;
  location_code: string;
  qty: string;
  unit_cost: string;
  lot_no: string;
}

export const OPENING_CSV_TEMPLATE = [
  "sku,barcode,location_code,qty,unit_cost,lot_no",
  "SHIRT-WHT-32,,KRR-SHOP,25,185.00,",
  "FAB-SUIT-NVY,,KRR-WH,120.5,95.00,LOT-2026-01",
].join("\n");

/** Split a single RFC-4180 CSV line into cells. */
export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

/**
 * Parse CSV text uploaded in the browser for Opening Stock (IN-08).
 * Accepts a header row (sku, barcode, location_code/location, qty/metres, unit_cost/cost, lot_no/lot)
 * or positional columns in that order.
 */
export function parseOpeningStockCsv(text: string): OpeningGridRow[] {
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) return [];

  const firstCells = splitCsvLine(lines[0]).map((c) => c.toLowerCase().replace(/[\s-]+/g, "_"));
  const knownHeaders = new Set([
    "sku", "variant_sku", "barcode", "location_code", "location",
    "qty", "quantity", "metres", "unit_cost", "cost", "rate", "lot_no", "lot", "roll_no",
  ]);
  const hasHeader = firstCells.some((c) => knownHeaders.has(c));

  const colIndex = (names: string[], fallback: number): number => {
    if (!hasHeader) return fallback;
    for (const n of names) {
      const idx = firstCells.indexOf(n);
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const idxSku = colIndex(["sku", "variant_sku"], 0);
  const idxBarcode = colIndex(["barcode"], 1);
  const idxLoc = colIndex(["location_code", "location"], 2);
  const idxQty = colIndex(["qty", "quantity"], 3);
  const idxMetres = colIndex(["metres"], -1);
  const idxCost = colIndex(["unit_cost", "cost", "rate"], 4);
  const idxLot = colIndex(["lot_no", "lot", "roll_no"], 5);

  const dataLines = hasHeader ? lines.slice(1) : lines;
  const rows: OpeningGridRow[] = [];
  for (const line of dataLines) {
    const cells = splitCsvLine(line);
    if (cells.every((c) => c === "")) continue;
    const get = (idx: number) => (idx >= 0 && idx < cells.length ? cells[idx].trim() : "");
    const qtyVal = get(idxQty) || get(idxMetres);
    rows.push({
      sku: get(idxSku),
      barcode: get(idxBarcode),
      location_code: get(idxLoc),
      qty: qtyVal,
      unit_cost: get(idxCost),
      lot_no: get(idxLot),
    });
  }
  return rows;
}

/** `?open=<id>` opens that record's drawer and removes the param from the URL. */
export function useOpenParam(open: (id: number) => void): void {
  const [params, setParams] = useSearchParams();
  const raw = params.get("open");
  useEffect(() => {
    const id = Number(raw);
    if (raw && id > 0) {
      open(id);
      const next = new URLSearchParams(params);
      next.delete("open");
      setParams(next, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raw]);
}
