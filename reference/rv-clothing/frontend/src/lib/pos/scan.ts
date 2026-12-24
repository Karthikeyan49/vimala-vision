/**
 * What a scanned or typed code means at the counter: a piece sticker, a roll, an item, a set — looked up in the saved item
 * list first, then on the server. The screen carries the answer out; nothing here changes the bill.
 */
import { api } from "@/lib/api/admin";
import { isApiError } from "@/lib/api/errors";
import type { CartView } from "./priceCart";
import { type BillLine, type PosBundle, type PosDevice, type PosItem } from "./store";

export type ScanAction =
  /** "3*" alone: the next item takes this quantity. */
  | { do: "quantity"; qty: number }
  | { do: "add"; item: PosItem; qty: number }
  | { do: "piece"; item: PosItem; code: string; rate: number | null; note?: string }
  | { do: "set"; bundle: PosBundle; qty: number }
  /** Cloth: ask for the metres (from this roll, when a roll was scanned). */
  | { do: "metres"; item: PosItem; lot: string | null }
  /** Not a code: take the marked match of the typed words. */
  | { do: "match" }
  | { do: "nothing" }
  /** `clear` empties the scan box; `prune` is a piece the saved list must forget. */
  | { do: "refuse"; message: string; clear?: boolean; prune?: string };

/** "3*SHIRT" → 3 and "SHIRT". */
export function parseScan(term: string): { qty: number | null; text: string } {
  const m = term.match(/^\s*(\d+(?:\.\d+)?)\s*\*\s*(.*)$/);
  return m ? { qty: Number(m[1]), text: m[2].trim() } : { qty: null, text: term.trim() };
}
/** Cloth is sold in decimals, everything else in whole pieces. */
export const wholeQty = (item: Pick<PosItem, "uom">, n: number) => (item.uom === "m" ? n : Math.max(1, Math.round(n)));

interface Piece { code: string; variant_id: number; location_id: number; location_name: string; status: string; bill_no: string | null; sale_rate: number | null; void_reason?: string | null }
interface Barcode { type: string; code: string; variant_id?: number | null; location_id?: number | null; location_name?: string | null; status?: string; bill_no?: string | null; sale_rate?: number | null; void_reason?: string | null; bundle_id?: number | null; lot_no?: string; qty?: number }
export interface ScanAt { view: CartView; lines: BillLine[]; device: PosDevice; network: boolean; pendingQty: number | null; hasMatch: boolean }

const SINGLE = "Unique piece barcode always adds quantity 1";
const UNKNOWN: ScanAction = { do: "refuse", message: "No item with that barcode / name" };
const TAG: ScanAction = { do: "refuse", message: "That is a bundle tag — scan the pieces.", clear: true };

/** A piece the server knows: in stock here and not yet on this bill, or why not. */
function pieceAction(p: Omit<Piece, "variant_id" | "location_id" | "location_name" | "status"> & Partial<Piece>, at: ScanAt, note?: string): ScanAction | null {
  if (p.status !== "in_stock") {
    return { do: "refuse", prune: p.code, message: p.status === "void" ? `Piece ${p.code} is void${p.void_reason ? `: ${p.void_reason}` : ""}` : `Piece ${p.code} is already ${(p.status ?? "").replace("_", " ")}${p.bill_no ? ` (${p.bill_no})` : ""}` };
  }
  if (p.location_id !== at.device.location_id) return { do: "refuse", prune: p.code, message: `Piece ${p.code} belongs to ${p.location_name ?? "another location"}` };
  if (at.lines.some((l) => l.piece_code?.toUpperCase() === p.code.toUpperCase())) return { do: "refuse", message: `Piece ${p.code} is already on this bill`, clear: true };
  const item = at.view.items.find((i) => i.id === p.variant_id);
  return item ? { do: "piece", item, code: p.code, rate: p.sale_rate ?? null, note } : null;
}

/** null = the server has no such code; "network" = it could not be asked. */
async function ask<T>(path: string, read: (r: T) => ScanAction | null): Promise<ScanAction | null | "network"> {
  try { return read((await api.get<T>(path)).data); } catch (e) { return isApiError(e) ? null : "network"; }
}
const lookupPiece = (code: string, at: ScanAt, note?: string) => ask<Piece>(`/piece-barcodes/lookup?code=${encodeURIComponent(code)}`, (p) => pieceAction(p, at, note));

const lookupBarcode = (code: string, at: ScanAt, qty: number | null, note?: string) => ask<Barcode>(`/barcodes/lookup?code=${encodeURIComponent(code)}&context=pos`, (r) => {
  if (r.type === "bundle_tag") return TAG;
  if (r.type === "piece") {
    const piece = pieceAction({ ...r, bill_no: r.bill_no ?? null, sale_rate: r.sale_rate ?? null } as Piece, at, note);
    if (piece) return piece;
  }
  if (r.type === "package" && r.bundle_id) {
    const bundle = (at.view.catalog.bundles ?? []).find((b) => b.id === r.bundle_id);
    if (bundle) return { do: "set", bundle, qty: Math.max(1, Math.round(qty ?? 1)) };
  }
  const item = r.variant_id ? at.view.items.find((i) => i.id === r.variant_id) : undefined;
  if (r.type === "roll" && item) return { do: "metres", item, lot: r.lot_no ?? "" };
  if ((r.type === "variant" || r.type === "supplier_barcode") && item) return item.uom === "m" && !qty ? { do: "metres", item, lot: null } : { do: "add", item, qty: wholeQty(item, (qty ?? 1) * (r.qty ?? 1)) };
  return r.variant_id || r.bundle_id ? { do: "refuse", message: "This item is unavailable at this counter." } : null;
});

/**
 * `typed` is what stands in the scan box; `code` a code from the camera (the box may still hold "3*" for it).
 * Order: bundle tag, piece sticker, roll label, item barcode, supplier or pack barcode, SKU, set, typed match, then the server.
 * The answer comes at once when the counter knows it (a fast scanner never waits), and as a promise only when the server is asked.
 */
export function readScan(typed: string, at: ScanAt, code?: string): ScanAction | Promise<ScanAction> {
  const { catalog, items } = at.view;
  const parsed = parseScan(typed);
  const text = code?.trim() ?? parsed.text;
  const prefix = code === undefined || !parsed.text ? parsed.qty : null;
  if (!text) return prefix ? { do: "quantity", qty: prefix } : { do: "nothing" };
  // A bundle tag (20 shirts tied together) is never sold as such: the pieces are scanned (brief v2 I8).
  if (text.toUpperCase().startsWith(catalog.bundle_tag_prefix ?? "BT-")) return TAG;
  const note = prefix && prefix !== 1 ? SINGLE : undefined;
  const qty = prefix ?? at.pendingQty;

  const known = (): ScanAction | Promise<ScanAction> => {
    const roll = (catalog.rolls ?? []).find((r) => r.barcode === text || r.roll_no.toUpperCase() === text.toUpperCase());
    const cloth = roll && items.find((i) => i.id === roll.variant_id);
    if (cloth) return { do: "metres", item: cloth, lot: roll.lot_no };
    // A supplier's or a pack's barcode stands for its variant (and its pack quantity).
    const alt = (catalog.alt_barcodes ?? []).find((a) => a.barcode === text);
    const altItem = alt && items.find((i) => i.id === alt.variant_id);
    const exact = items.find((i) => i.barcode && i.barcode === text) ?? altItem ?? items.find((i) => i.variant_sku.toLowerCase() === text.toLowerCase());
    const n = (qty ?? 1) * (alt && exact === altItem ? alt.pack_qty : 1);
    if (exact) return exact.uom === "m" && !qty ? { do: "metres", item: exact, lot: null } : { do: "add", item: exact, qty: wholeQty(exact, n) };
    const bundle = (catalog.bundles ?? []).find((b) => (b.barcode && b.barcode === text) || b.code.toLowerCase() === text.toLowerCase());
    if (bundle) return { do: "set", bundle, qty: Math.max(1, Math.round(n)) };
    if (text === parsed.text && at.hasMatch) return { do: "match" };
    return at.network && text.length >= 2 ? askServer() : UNKNOWN;
  };
  const askServer = async (): Promise<ScanAction> => {
    const found = await lookupBarcode(text, at, qty, note);
    if (found && found !== "network") return found;
    const piece = text.length >= 4 ? await lookupPiece(text, at, note) : null;
    return piece && piece !== "network" ? piece : UNKNOWN;
  };

  // One sticker per piece (Meeting 3 item 3): the saved list may be old, so the server is asked when it can be.
  const piece = (catalog.piece_barcodes ?? []).find((p) => p.code.toUpperCase() === text.toUpperCase());
  if (!piece) return known();
  if (at.lines.some((l) => l.piece_code?.toUpperCase() === piece.code.toUpperCase())) return { do: "refuse", message: `Piece ${piece.code} is already on this bill`, clear: true };
  const saved = (): ScanAction | Promise<ScanAction> => {
    const item = items.find((i) => i.id === piece.variant_id);
    return item ? { do: "piece", item, code: piece.code, rate: piece.sale_rate ?? null, note } : known();
  };
  if (!at.network) return saved();
  return lookupPiece(piece.code, at, note).then((found) => {
    if (found === "network") return saved();
    return found ?? { do: "refuse", message: `Piece ${piece.code} is no longer in stock`, prune: piece.code };
  });
}
