/**
 * The words for every status the server sends, so a value reads the same on every screen. Colours are in
 * components/StatusBadge.tsx.
 */
export const STATUS_LABELS: Record<string, string> = {
  // Connections
  active: "Active", ending: "Ending soon", expired: "Expired", inactive: "Inactive", no_plan: "No plan date", disconnected: "Disconnected", pending: "Pending",
  // Tickets
  new: "New", assigned: "Assigned", accepted: "Accepted", fixed: "Fixed", closed: "Closed", cancelled: "Cancelled", temporary: "Temporary fix",
  issue: "Issue", collection: "Collection", recovery: "Recovery", office: "Office", recharge: "Recharge",
  // New connection and shifting
  application: "Application", allotted: "Allotted", materials: "Materials issued", installed: "Installed", moved: "Moved",
  // Money
  later: "Pay later", unpaid: "Unpaid", part: "Part paid", paid: "Paid", posted: "Saved", with_staff: "With staff", in_office: "In office",
  cash: "Cash", gpay: "Google Pay", online: "Online", bank: "Bank",
  // Uploads
  preview: "Preview", applied: "Applied", undone: "Undone",
  // Store
  draft: "Draft", requested: "Requested", issued: "Issued", returned: "Returned", received: "Received", in_stock: "In stock", in_service: "In service", exchanged: "Exchanged", scrapped: "Scrapped",
  submitted: "Waiting for approval", approved: "Approved", rejected: "Sent back", partially_received: "Part received", purchased: "Received", on_order: "On order", under_repair: "Under repair", void: "Cancelled", confirmed: "Confirmed", recorded: "Received",
  given: "Given", replacement: "Replacement", epon_gpon: "EPON to GPON", shifting: "Shifting", sale: "Sale",
  low: "Low stock", ok: "In stock", none: "None left",
  // Staff
  present: "Present", absent: "Absent", half_day: "Half day", leave: "Leave", permission: "Permission", week_off: "Weekly off", holiday: "Holiday",
  test: "Test only", sent: "Sent", failed: "Failed",
};

/** "part_received" → "Part received" when nobody gave it a word. */
export function statusLabel(value: string | null | undefined): string {
  if (!value) return "";
  if (STATUS_LABELS[value]) return STATUS_LABELS[value];
  const s = value.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}
