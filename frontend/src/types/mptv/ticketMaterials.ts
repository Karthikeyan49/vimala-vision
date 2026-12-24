// ── Material used on a job (migration 157) ──────────────────────────────────

/** What a material line takes out of: an asset type, serialised stock, or stock by quantity (207). */
export type MaterialKind = "asset" | "serial" | "stock";

/** One consumable claimed against a ticket. Stock moves only on approval. */
export interface TicketMaterial {
  id: number;
  ticket_id: number;
  ticket_number?: string | null;
  /** Only the desk's cross-job queue carries these. */
  ticket_title?: string | null;
  /** The viewer recorded this line — so somebody else approves it (208). */
  recorded_by_me?: boolean;
  ticket_subject?: string | null;
  /** Null on an asset line (migration 175). */
  product_id: number | null;
  product_name: string | null;
  product_sku?: string | null;
  /**
   * "asset" names a type + quantity; "serial" is serialised stock taken out
   * unit by unit; "stock" is a quantity item that goes through the issue ledger.
   */
  item_kind?: MaterialKind;
  asset_type?: string | null;
  /** What to print, whichever kind it is — asset_type for an asset, else product_name. */
  item_name?: string | null;
  quantity: number;
  /** Copied off the product when recorded, so a job cannot invent its own unit. */
  uom: string;
  status: "pending" | "approved" | "rejected";
  recorded_by: number | null;
  recorded_by_name: string | null;
  recorded_at: string;
  approved_by_name: string | null;
  approved_at: string | null;
  /** The stock_issues row that absorbed it — what makes an approval reversible. */
  stock_issue_id: number | null;
  reject_reason: string | null;
  notes: string | null;
}

/** A pickable material, with what is on the shelf right now. */
export interface MaterialCatalogueItem {
  /** Which of the three kinds. Missing on an older server, which only sent assets. */
  kind?: MaterialKind;
  /** An asset is picked by TYPE; the type IS what the picker sends back. Null for stock. */
  asset_type: string | null;
  /** A stock item's catalogue id. Null for an asset. */
  product_id?: number | null;
  name: string;
  sku?: string | null;
  unit: string | null;
  /** In-stock units (asset / serial) or quantity on hand (stock). */
  on_hand: number;
}

export interface TicketMaterialFeed {
  materials: TicketMaterial[];
  catalogue: MaterialCatalogueItem[];
}
