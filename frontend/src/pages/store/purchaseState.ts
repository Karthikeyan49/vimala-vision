import type { PurchaseRequest } from "@/types/mptv/purchases";

/** Where an order is: Request, Ordered, Received, Checked. `at` is -1 for one that was stopped. */
export function orderState(p: Pick<PurchaseRequest, "status" | "po_number">): { at: number; label: string; tone: string } {
  switch (p.status) {
    case "draft": return { at: 0, label: "Draft", tone: "draft" };
    case "submitted": return { at: 0, label: "Request", tone: "requested" };
    case "approved": return { at: 1, label: "Ordered", tone: "issued" };
    case "partially_received": return { at: 2, label: "Part received", tone: "partially_received" };
    case "purchased": return { at: 3, label: "Received and checked", tone: "received" };
    default: return { at: -1, label: p.po_number ? "Cancelled" : "Sent back", tone: "rejected" };
  }
}
