export interface Product {
  id: number;
  name: string;
  /**
   * When the product was added. AdminProductsController::format has always
   * returned it and this type never declared it, so anything wanting to order
   * items by age had no field to read.
   */
  created_at?: string | null;
  sku: string;
  category: string | null;
  description: string | null;
  unit: string | null;
  unit_price: number;
  /** Everything ever RECEIVED. Only ever goes up — never sellable stock. */
  stock_qty: number;
  /**
   * What is actually on the shelf: `stock_qty` − consumed − still out on an
   * open issue, served by AdminProductsController::ON_HAND_SQL.
   *
   * Use this, never `stock_qty`, for "can we sell it / can we fit it". Null on
   * a response from an endpoint that does not compute it, so callers fall back
   * explicitly rather than reaching for the wrong number by habit.
   */
  on_hand?: number | null;
  is_active: boolean;
  /** Received as machines with serial numbers rather than as a stock quantity (§6.8). */
  is_serialised?: boolean;
  /**
   * For a serialised item only — its units live in `machines`, not `stock_qty`,
   * so the detail page reads these instead (AdminProductsController::show). A
   * Box/ONT only leaves the shelf by being SOLD to an operator or customer (it
   * is never issued to a technician), so the buckets are on-the-shelf, sold, and
   * everything received. Absent for a plain-stock item.
   */
  serialised_in_stock?: number;
  serialised_sold?: number;
  serialised_received?: number;
  /**
   * The sellable subset of `serialised_in_stock` — the units nobody has put on
   * an order yet. A unit sitting on a draft sales order is still physically on
   * the shelf, so it counts in `serialised_in_stock`, but offering it on a
   * second order is how one serial reaches two operators. Sent by the LIST
   * endpoint, which is where the pickers read from.
   */
  serialised_free?: number;
  /** Migration 160 — printed on a tax invoice. */
  hsn_code?: string;
  /** Per cent. `null` means unset and the tenant default answers; 0 is nil-rated. */
  gst_rate?: number | null;
  /** Migration 187 — what one unit costs to buy (the sell figure is `unit_price`). 0 = unrecorded. */
  buy_price?: number;
  /** Migration 187 — the GST the supplier charges. `null` = tenant default; 0 = nil-rated. */
  buy_gst_rate?: number | null;
}
