// ── v2 §7.3 — Stock issued to a technician, and returned ────────────────────

export interface StockIssue {
  id: number;
  product_id: number;
  product_name: string | null;
  product_sku: string | null;
  employee_id: number;
  employee_name: string | null;
  ticket_id: number | null;
  ticket_number: string | null;
  qty_issued: number;
  qty_returned: number;
  qty_consumed: number;
  /** issued − returned − consumed, computed server-side. */
  outstanding: number;
  uom: string;
  issued_at: string;
  closed_at: string | null;
  is_open: boolean;
  notes: string | null;
}

export interface OutstandingStockRow {
  employee_id: number;
  employee_name: string | null;
  product_id: number;
  product_name: string | null;
  uom: string;
  outstanding: number;
}
