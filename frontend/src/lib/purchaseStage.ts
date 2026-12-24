import { statusClass } from "@/lib/mptv";
import type { PurchaseRequest } from "@/types/mptv/purchases";

/**
 * What to call a purchase at each point (migration 207).
 *
 * One record is a REQUEST until somebody confirms it and then an ORDER, so the
 * stored status alone reads wrong on half the screens: "approved" means a
 * confirmed order, and "rejected" means a request sent back to its requester —
 * or, once it has a PO number, an order that was cancelled. Every purchase
 * screen names a status through this, so the list, the detail and the badge
 * cannot disagree.
 */
export function purchaseStatusLabel(pr: Pick<PurchaseRequest, "status" | "po_number" | "sent_at">): string {
  switch (pr.status) {
    case "draft":              return "Draft";
    case "submitted":          return "Waiting for confirmation";
    case "rejected":           return pr.po_number ? "Cancelled" : "Sent back";
    case "approved":           return pr.sent_at ? "Sent to vendor" : "Confirmed";
    case "partially_received": return "Part received";
    case "purchased":          return "Received";
    default:                   return String(pr.status).replace(/_/g, " ");
  }
}

/** The badge colour for that label, borrowing the shared status palette. */
export function purchaseStatusClass(pr: Pick<PurchaseRequest, "status" | "po_number" | "sent_at">): string {
  switch (pr.status) {
    case "rejected": return statusClass(pr.po_number ? "closed" : "rejected");
    case "approved": return statusClass(pr.sent_at ? "assigned" : "approved");
    default:         return statusClass(pr.status);
  }
}

/** A record is an ORDER once it has a PO number, or once it is past the request statuses. */
export function isPurchaseOrder(pr: Pick<PurchaseRequest, "status" | "po_number" | "stage">): boolean {
  if (pr.stage) return pr.stage === "order";
  return !!pr.po_number || !["draft", "submitted", "rejected"].includes(pr.status);
}
