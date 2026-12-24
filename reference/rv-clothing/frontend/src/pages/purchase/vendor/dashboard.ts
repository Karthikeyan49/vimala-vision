import type { DetailTab } from "@/components/DetailTabs";

export interface CycleTotal { count: number; open: number; value: number; unpaid?: number }
export interface VendorSummary {
  cycle: Record<"rfqs" | "orders" | "receipts" | "bills" | "payments" | "returns", CycleTotal>;
  attention: { kind: string; label: string; count: number; amount: number; link: string }[];
  recent: { at: string; kind: string; ref_no: string; text: string; amount: number; link: string }[];
}
export const cycleCells = [
  { key: "rfqs", label: "RFQs", tab: "rfqs" }, { key: "orders", label: "Orders", tab: "orders" },
  { key: "receipts", label: "Goods received", tab: "receipts" }, { key: "bills", label: "Bills", tab: "bills" },
  { key: "payments", label: "Paid", tab: "payments" }, { key: "returns", label: "Returned", tab: "returns" },
] as const;

/** Only expose tabs whose underlying lists the user may read. */
export function vendorTabs(jobWorker: boolean, money = true, purchase = true): DetailTab[] {
  return [
    { value: "overview", label: "Overview" },
    ...(purchase ? [{ value: "orders", label: "Orders" }, { value: "receipts", label: "Receipts" }] : []),
    ...(money ? [{ value: "bills", label: "Bills & debit notes" }, { value: "payments", label: "Payments" }, { value: "returns", label: "Returns" }] : []),
    ...(purchase ? [{ value: "rfqs", label: "RFQs & quotes" }] : []),
    { value: "items", label: "Items & rates" },
    ...(jobWorker && money ? [{ value: "job-work", label: "Job work" }] : []),
    ...(purchase ? [{ value: "performance", label: "Performance" }] : []),
    ...(money ? [{ value: "statement", label: "Statement" }] : []),
    { value: "notes", label: "Notes & files" },
  ];
}

export interface VendorDocument {
  id: number; kind: string; ref_no: string; doc_date: string; status: string;
  value: number; balance: number; reason: string; link: string;
}
