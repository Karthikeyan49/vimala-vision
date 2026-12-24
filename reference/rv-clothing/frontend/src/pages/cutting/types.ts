/** Shapes of the cutting API (backend/controllers/CutOrderController.php, RollController.php, BomController::standardFor). */

/** A mix of sizes that fits the rolls: a share of every size, or the most sets. */
export interface CutMix { sets: number; lines: { variant_id: number; size: string; wanted: number; qty: number }[]; components: { component_no: number; component: string; metres_needed: number; wastage: number; remnant: number }[] }
export interface Roll {
  id: number; roll_no: string; barcode: string; variant_id: number; lot_no: string; supplier_lot: string | null; fabric_name: string; variant_sku: string; colour: string | null;
  metres_received: number; metres_left: number; metres_held?: number; metres_in_transit?: number; width_in: number | null; shade: string | null;
  gsm?: number | null; shrinkage_pct?: number | null; defect_notes?: string | null;
  status: string; state: "in_stock" | "in_transit" | "pending_qc" | "rejected" | "returned_to_supplier" | "consumed" | "scrapped"; qc_status?: string | null;
  location_id: number | null; location_name: string | null; home_location_id: number; home_location_name?: string; grn_no?: string | null; supplier_name?: string | null; cuts?: number;
  created_at: string;
  places?: { location_id: number; location_name: string; location_type: string; on_hand: number }[];
}

export interface StandardSize {
  variant_id: number; size: string | null; variant_sku: string; bom_id: number | null; version_no: number | null; school_specific: boolean;
  metres_per_pc: number | null; wastage_pct: number; slabs: { min_qty: number; metres_per_pc: number }[]; fabric_variant_id: number | null;
}

/** One fabric of a set (brief v2 I1): 1 is the main fabric; a boys' set is shirting (1) and suiting (2). */
export interface StandardComponent {
  component_no: number; component: string; fabric_variant_id: number | null; fabric_label: string | null;
  sizes: { variant_id: number; size: string | null; bom_id: number | null; version_no: number | null; metres_per_pc: number | null; slabs: { min_qty: number; metres_per_pc: number }[] }[];
}

export interface Standard {
  item: { id: number; sku: string; name: string; item_type: string; uom: string; school_id: number | null; kit_fabric_variant_id: number | null; kit_metres: number | null };
  school_id: number | null; pattern: { id?: number | null; code: string | null; name: string | null }; fabric_variant_id: number | null; fabric_label: string | null; sizes: StandardSize[];
  components: StandardComponent[];
}

/** POST /cutting/plan-set, mode single: the most complete sets from the rolls of each fabric. */
export interface SetPlanSingle {
  mode: "single"; variant_id: number; size: string; sets: number; limiting: { component_no: number; component: string; fabric_label: string } | null;
  components: { component_no: number; component: string; fabric_label: string; metres_per_set: number; possible: number; metres: number;
    rolls: { roll_id: number | null; label: string; metres: number; can_give: number; sets: number; metres_used: number; left: number; left_usable: boolean }[] }[];
}

/** POST /cutting/plan-set, mode requirement: each fabric's metres for a size mix, what is short, and the nearest mix that fits. */
export interface SetPlanRequirement {
  mode: "requirement"; batch: number; short: boolean | null;
  components: ({ component_no: number; component: string; fabric_label: string } & RequirementPlan)[];
  fits: (CutMix & { other?: CutMix }) | null;
}

export interface PackResult { pack_sets: number; pieces: number; sets: number; metres_used: number; left: number; left_usable: boolean; wastage: number; wastage_pct: number }
export interface MixLine { key: number; label: string; sets: number; metres_per_set: number; metres: number }
export interface MixResult { lines: MixLine[]; sets: number; metres_used: number; left: number; left_usable: boolean; wastage: number; wastage_pct: number; rounds?: number }

export interface RollPlan {
  length: number; end_loss: number; usable_length: number; min_usable: number;
  single: { key: number; label: string; metres_per_set: number; packs: PackResult[] }[];
  mixed: MixResult; balanced: MixResult;
}

export interface RequirementPlan {
  metres_needed: number; metres_available: number; rolls_used: number; metres_short: number; remnant: number; wastage: number;
  plan: { roll_id: number | null; lot_no: string; label: string; metres: number; cut: { key: number; label: string; pieces: number; metres: number }[]; metres_used: number; left: number; left_usable: boolean }[];
  short: { key: number; label: string; pieces: number; metres: number }[];
}

export interface PlanResponse<R> {
  mode: "roll" | "requirement"; standard: Standard; missing: string[]; settings: { end_loss: number; min_usable: number };
  warning?: string; roll?: Roll | null; batch?: number; result: R;
}

export interface CutOrderRow {
  id: number; cut_no: string; cut_date: string; location_id: number; location_name: string; location_type: string; school_name: string | null; output_name: string; fabric_name: string;
  purpose: "sale" | "production"; wo_no: string | null; pieces_sets: number; metres_before: number; metres_pieces: number; metres_wastage: number; metres_remnant: number;
  metres_scrapped: number; metres_used: number; wastage_pct: number; size_mix: string | null; roll_count: number; status: string; created_by_name: string | null; plan_mode: string;
  variance_note: string | null; notes: string | null;
  cutter_id?: number | null; cutter_name?: string | null;
}

export interface CutOrderDetail extends CutOrderRow {
  output_sku: string; fabric_sku: string;
  rolls: { id: number; roll_id: number | null; roll_no: string | null; lot_no: string; metres_before: number; metres_left: number; metres_pieces: number; metres_wastage: number; remnant_action: string;
    component_no: number; fabric_label: string | null }[];
  components: { component_no: number; component: string | null; fabric_label: string | null; rolls: number; metres_pieces: number; metres_wastage: number; metres_left: number }[];
  parts: { id: number; component_no: number; component: string | null; size: string | null; metres_per_set: number; metres: number }[];
  lines: { id: number; variant_id: number; size: string | null; variant_sku: string; barcode: string | null; pack_sets: number; packs: number; qty_sets: number; metres_per_set: number; metres: number }[];
}

/** "2.50 m" with up to two decimals. */
export const metres = (n: number | null | undefined) => (n === null || n === undefined ? "—" : `${Math.round(n * 100) / 100} m`);
