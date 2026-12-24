import type { PurchaseRequestStatus } from "./common";

// ── Inventory dashboard ──────────────────────────────────────────────────────
//
// The whole lifecycle on one page: bought, arrived, on the shelf, out with
// somebody, about to become a fault.

export interface InventoryAlert {
  kind: "maintenance" | "movement" | "stock" | "expiry" | "purchase" | "inward";
  severity: "critical" | "warn" | "info";
  title: string;
  detail: string;
  /** Where to go and do something about it. */
  link: string;
}

export interface InventoryDashboard {
  stock: {
    items: number;
    /** On hand: received, minus what was consumed on jobs, minus what is out. */
    units: number;
    /** Everything ever received — `products.stock_qty`, which only goes up. */
    received: number;
    value: number;
    out_of_stock: number;
    open_issues: number;
    qty_out: number;
    low_stock: Array<{ id: number; name: string; sku: string | null; stock_qty: number; unit: string | null }>;
  };
  machines: {
    total: number; on_order: number; in_stock: number; issued: number;
    installed: number; under_repair: number; awaiting_inward: number;
    out_count: number; stale_count: number; holders: number; longest_out: number;
    out: Array<{
      id: number; machine_id: string; make: string; serial_no: string; model: string;
      employee_name: string | null; purpose: string; moved_at: string; hours_out: number;
    }>;
  };
  vehicles: {
    total: number; on_order: number; active: number; in_service: number;
    awaiting_setup: number; out_count: number; stale_count: number;
    available: number; longest_out: number;
    out: Array<{
      id: number; registration: string; make: string; model: string;
      employee_name: string | null; purpose: string; destination: string;
      taken_at: string; hours_out: number;
    }>;
  };
  maintenance: {
    overdue_count: number; due_count: number; approaching_count: number; expiring_count: number;
    items: Array<{
      kind: "machine" | "vehicle"; id: number; code: string; label: string;
      due_on: string; days_left: number; state: "overdue" | "due" | "approaching";
    }>;
    expiring: Array<{ id: number; code: string; label: string; expiry_date: string; days_left: number }>;
  };
  purchases: {
    draft: number; submitted: number; approved: number;
    partially_received: number; completed: number;
    spend_month: number; orders_month: number;
    trend: Array<{ month: string; spend: number; orders: number }>;
    awaiting_receipt: Array<{
      id: number; pr_number: string; bill_no: string; vendor: string | null;
      request_date: string; status: PurchaseRequestStatus; days_open: number; line_count: number;
    }>;
  };
  /** How long is "too long" to be out, in hours. */
  stale_hours: number;
  alerts: InventoryAlert[];
}
