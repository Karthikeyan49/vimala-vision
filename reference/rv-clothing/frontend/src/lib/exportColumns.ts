import type { ExportColumn } from "@/lib/exportCsv";
import { formatDate, formatDateTime } from "@/lib/format";
import { statusLabel } from "@/lib/status";

/**
 * What each list page exports from its ⋮.
 *
 * Declared here once per list, with the words the table heading already uses,
 * so the file reads like the screen it came from. A column reads a field of the
 * row by key ("financials.payment_status" for a nested one) and formats it by
 * kind: money and numbers stay numbers so a spreadsheet can add them up.
 */
type Kind = "text" | "date" | "datetime" | "money" | "number" | "status" | "yesno" | "active";
type Getter = (row: unknown) => string | number | null | undefined;

export interface ExportSpec {
  /** Remembers the column choice, and names the file. */
  key: string;
  title: string;
  columns: ExportColumn<unknown>[];
  /** Turns on the dialog's From/To range over this date field. */
  date?: { label: string; key: string };
}

export function pickValue(row: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((v, k) => (v !== null && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined), row);
}

function col(key: string, label: string, kind: Kind | Getter = "text", offByDefault = false): ExportColumn<unknown> {
  const value: Getter = typeof kind === "function" ? kind : (row) => {
    const v = pickValue(row, key);
    if (v === null || v === undefined || v === "") return "";
    switch (kind) {
      case "date": return formatDate(String(v));
      case "datetime": return formatDateTime(String(v));
      case "money":
      case "number": { const n = Number(v); return Number.isFinite(n) ? n : String(v); }
      case "status": return statusLabel(String(v));
      case "yesno": return v ? "Yes" : "No";
      case "active": return v ? "Active" : "Inactive";
      default: return String(v);
    }
  };
  return { key, label, value, offByDefault };
}

const status = col("is_active", "Status", "active");

const c = col;

/** Every list's export, keyed by screen. */
export const EXPORTS = {
  items: { key: "items", title: "Items & Variants", columns: [c("sku", "SKU"), c("name", "Item"), c("item_type", "Type", "status"), c("category", "Style"), c("school_name", "School"), c("sizes", "Sizes"), c("uom", "Unit"), c("barcodes", "Barcodes"), c("base_rate", "Base rate", "money"), c("on_hand", "On hand", "number"), status] },
  schools: { key: "schools", title: "Schools", columns: [c("code", "Code"), c("name", "School"), c("season", "Season"), c("class_groups", "Class groups"), c("linked_styles", "Linked styles", "number"), c("contact_person", "Contact"), c("phone", "Phone"), status] },
  customers: { key: "customers", title: "Customers", columns: [c("code", "Code"), c("name", "Customer"), c("mobile", "Mobile"), c("gstin", "GSTIN"), c("city", "City"), c("credit_days", "Credit days", "number"), c("credit_limit", "Credit limit", "money"), c("outstanding", "Outstanding", "money"), c("overdue", "Overdue", "money"), c("last_order_date", "Last order", "date"), c("sales_fy", "Sales this year", "money"), status] },
  vendors: { key: "vendors", title: "Suppliers", columns: [c("code", "Code"), c("name", "Supplier"), c("mobile", "Mobile"), c("gstin", "GSTIN"), c("city", "City"), c("payable", "We owe", "money"), c("overdue", "Overdue", "money"), c("open_po_value", "On order", "money"), c("last_purchase", "Last purchase", "date"), c("on_time_pct", "On time %", "number"), c("rejection_pct", "Rejected %", "number"), status] },
  locations: { key: "locations", title: "Locations", columns: [c("code", "Code"), c("name", "Location"), c("type", "Type", "status"), c("parent_name", "Parent"), c("manager_name", "Manager"), c("stall_start", "Stall from", "date"), c("stall_end", "Stall to", "date"), c("tracks_stock", "Stock", "yesno"), c("pos_enabled", "POS", "yesno"), status] },
  prices: { key: "price-rules", title: "Price Rules", date: { label: "Valid from", key: "valid_from" }, columns: [c("name", "Price rule"), c("item_name", "Item"), c("size", "Size"), c("school_name", "School"), c("party_name", "Customer"), c("channel", "Channel", "status"), c("rate", "Rate", "money"), c("min_qty", "Min qty", "number"), c("valid_from", "Start", "date"), c("valid_to", "End", "date"), c("priority", "Priority", "number")] },
  purchaseOrders: { key: "purchase-orders", title: "Purchase Orders", date: { label: "PO date", key: "po_date" }, columns: [c("po_no", "PO no"), c("supplier_name", "Supplier"), c("po_date", "Order date", "date"), c("expected_date", "ETA", "date"), c("line_count", "Lines", "number"), c("ordered_qty", "Ordered", "number"), c("received_qty", "Received", "number"), c("total", "Value", "money"), c("status", "Status", "status")] },
  receipts: { key: "goods-receipts", title: "Goods Receipts", date: { label: "Receipt date", key: "receipt_date" }, columns: [c("grn_no", "GRN no"), c("po_no", "PO"), c("supplier_name", "Supplier"), c("receipt_date", "Date", "date"), c("lots", "Lot / roll"), c("received", "Received", "number"), c("accepted", "Accepted", "number"), c("rejected", "Rejected", "number"), c("supplier_bill_no", "Supplier bill"), c("status", "Status", "status")] },
  stock: { key: "stock", title: "Stock Overview", columns: [c("variant_sku", "SKU"), c("item_name", "Item"), c("size", "Size"), c("location_name", "Location"), c("uom", "Unit"), c("lots", "Lots"), c("on_hand", "On hand", "number"), c("reserved", "Reserved", "number"), c("available", "Available", "number"), c("in_transit", "In transit", "number"), c("quarantine", "Quarantine", "number"), c("min_qty", "Minimum", "number")] },
  transfers: { key: "transfers", title: "Stock Transfers", date: { label: "Requested", key: "created_at" }, columns: [c("transfer_no", "Transfer no"), c("from_name", "From"), c("to_name", "To"), c("items", "Items"), c("requested", "Requested", "number"), c("dispatched", "Dispatched", "number"), c("received", "Received", "number"), c("status", "Status", "status"), c("required_date", "Required", "date")] },
  boms: { key: "boms", title: "BOM & Consumption", columns: [c("output_name", "Style / kit"), c("size", "Size"), c("school_name", "School"), c("fabric_sku", "Fabric SKU"), c("metres_per_pc", "Metres / pc", "number"), c("wastage_pct", "Waste %", "number"), c("version_no", "Version", "number"), c("effective_from", "Effective", "date"), c("status", "Status", "status")] },
  workOrders: { key: "work-orders", title: "Work Cards", date: { label: "Due", key: "due_date" }, columns: [c("wo_no", "WO no"), c("unit_name", "Unit"), c("style_name", "Style"), c("size_mix", "Sizes"), c("planned_pcs", "Planned pcs", "number"), c("issued_m", "Issued m", "number"), c("good_pcs", "Good pcs", "number"), c("due_date", "Due date", "date"), c("status", "Status", "status")] },
  salesOrders: { key: "sales-orders", title: "Sales Orders", date: { label: "Order date", key: "order_date" }, columns: [c("so_no", "Order no"), c("channel", "Channel", "status"), c("customer_name", "Customer"), c("school_name", "School"), c("items", "Items"), c("qty", "Qty", "number"), c("short_qty", "Short", "number"), c("required_date", "Required by", "date"), c("total", "Value", "money"), c("status", "Status", "status")] },
  posBills: { key: "pos-bills", title: "Counter bills", date: { label: "Billed", key: "billed_at" }, columns: [c("bill_no", "Receipt no"), c("billed_at", "When", "datetime"), c("location_name", "Location"), c("cashier_name", "Cashier"), c("salesperson_name", "Salesperson"), c("customer_name", "Customer"), c("item_qty", "Items", "number"), c("payment_type", "Paid by", "status"), c("discount", "Discount", "money"), c("tax_amount", "Tax", "money"), c("cash_amount", "Cash", "money"), c("upi_amount", "UPI", "money"), c("card_amount", "Card", "money"), c("voucher_amount", "Voucher", "money"), c("advance_amount", "Advance", "money"), c("exchange_credit", "Exchange", "money"), c("account_amount", "On account", "money"), c("net_amount", "Total", "money"), c("sync_status", "Sync", "status")] },
  dispatches: { key: "dispatches", title: "Dispatches", date: { label: "Packed", key: "packed_at" }, columns: [c("dispatch_no", "Dispatch"), c("so_no", "Order"), c("customer_name", "Customer"), c("location_name", "Source site"), c("packed_qty", "Packed", "number"), c("dispatch_date", "Shipped", "date"), c("transporter_name", "Transporter", (row) => String(pickValue(row, "transporter_name") ?? pickValue(row, "carrier") ?? "")), c("vehicle_no", "Vehicle no"), c("lr_no", "LR no"), c("ewb_no", "E-way bill"), c("tracking_no", "Tracking"), c("invoice_no", "Invoice"), c("check_status", "School check", "status"), c("status", "Status", "status")] },
  invoices: { key: "invoices", title: "Invoices", date: { label: "Date", key: "invoice_date" }, columns: [c("invoice_no", "Document no"), c("doc_type", "Type", "status"), c("party_name", "Party"), c("source_no", "Source"), c("invoice_date", "Date", "date"), c("total", "Amount", "money"), c("paid", "Paid", "money"), c("due", "Due", "money"), c("status", "Status", "status")] },
  bills: { key: "supplier-bills", title: "Supplier bills", date: { label: "Bill date", key: "bill_date" }, columns: [c("bill_no", "Bill no"), c("supplier_name", "Supplier"), c("po_no", "PO"), c("grn_no", "GRN"), c("bill_date", "Date", "date"), c("due_date", "Due date", "date"), c("total", "Amount", "money"), c("paid", "Paid", "money"), c("due", "Due", "money"), c("status", "Status", "status")] },
  outstanding: { key: "outstanding", title: "Outstanding", columns: [c("party_name", "Party"), c("doc_no", "Document"), c("doc_date", "Date", "date"), c("due_date", "Due date", "date"), c("total", "Total", "money"), c("paid", "Paid", "money"), c("balance", "Balance", "money"), c("ageing", "Ageing")] },
  staff: { key: "staff", title: "Staff", columns: [c("code", "Code"), c("name", "Name"), c("phone", "Mobile"), c("role_title", "Role"), c("department", "Team"), c("location_name", "Works at"), c("is_salesperson", "Salesperson", "yesno"), c("commission_pct", "Commission %", "number"), c("supervisor_name", "Supervisor"), c("login_name", "Login"), c("is_active", "Status", "active")] },
  agreements: { key: "school-agreements", title: "School agreements", columns: [c("agreement_no", "Agreement"), c("school_name", "School"), c("start_date", "Starts", "date"), c("end_date", "Ends", "date"), c("state", "Status", "status"), c("expected_strength", "Expected students", "number"), c("buffer_pct", "Buffer %", "number"), c("sets_per_student", "Sets per student", "number"), c("lines_count", "Items", "number"), c("est_value", "Estimated value", "money")] },
  users: { key: "users", title: "Users", columns: [c("name", "User"), c("email", "Email"), c("phone", "Mobile"), c("role_label", "Role"), c("sites", "Assigned sites"), c("pos_allowed", "POS allowed", "yesno"), c("last_login_at", "Last login", "datetime"), status] },
} satisfies Record<string, ExportSpec>;
