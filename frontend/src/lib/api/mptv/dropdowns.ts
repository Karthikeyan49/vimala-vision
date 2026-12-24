// ── Dropdown options — req.md §1.10 / §1.11 "Custom Add, saved for reuse" ────
// The transport already exists as `dropdownOptionsApi` and the UI as
// <CreatableCombobox>; only the key names are our.

/** The dropdown keys the business uses. Namespaced so they never collide. */
export const DROPDOWN_KEYS = {
  customerType:    "mptv_customer_type",
  customerSubType: "mptv_customer_sub_type",
  salesItem:       "mptv_sales_item",
  machineCategory: "mptv_machine_category",
  machineMake:     "mptv_machine_make",
  // v2 — seeded by migration 124; "Custom Add, saved for reuse" comes free
  // because these lists live in `settings` like every other the business dropdown.
  defectCategory:  "mptv_defect_category",
  itemType:        "mptv_item_type",
  // The Asset and Stock pages keep separate type lists (migration 146). They
  // answer to different people and grow apart: headend and technician kit on
  // one side, the two things a customer gets on the other. `itemType` above
  // stays for rows created before the split.
  assetType:       "mptv_asset_type",
  stockType:       "mptv_stock_type",
  itemSubtype:     "mptv_item_subtype",
  lineProvider:    "mptv_line_provider",
  // Address parts. Typed freely they become "Arakkonam", "arakkonam" and
  // "Arakonam" — three places to every filter and report that groups by them.
  taluk:           "mptv_taluk",
  district:        "mptv_district",
  state:           "mptv_state",
} as const;
