/** A sales/stock item from the catalogue (/admin/products). */
export interface Product {
  id: number;
  name: string;
  sku: string;
  category: string | null;
  description: string | null;
  unit: string;
  unit_price: number;
  stock_qty: number;
  is_active: boolean;
  /**
   * What is actually on the shelf, as AdminProductsController::ON_HAND_SQL
   * computes it — `stock_qty` minus what has been consumed and what is still
   * out on an open issue.
   *
   * Returned by the list and the single record and never declared here, so
   * anything wanting the real shelf figure reached for `stock_qty`, which only
   * ever goes up. Optional because the shared Products page reads this same
   * type from endpoints that do not all compute it.
   */
  on_hand?: number | null;
  /**
   * the business §6.8 — received as machines with serial numbers rather than as a
   * stock quantity. Optional because the field only exists once the the business
   * migration has run, and the shared Products page reads this same type.
   */
  is_serialised?: boolean;
  /** Migration 160 — printed on a tax invoice. */
  hsn_code?: string;
  /** Per cent. `null` means unset and the tenant default answers; 0 is nil-rated. */
  gst_rate?: number | null;
  created_at: string;
}
