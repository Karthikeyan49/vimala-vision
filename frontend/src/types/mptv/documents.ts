// ── v2 §1.8 / §6.9 — documents ──────────────────────────────────────────────

export interface AttachedDocument {
  attachment_id: number;
  category: string;
  label?: string;
  original_name: string | null;
  mime_type: string | null;
  size_bytes: number | null;
  created_at: string;
}
// ── Asset Purchases — the "precious materials" bill register ────────────────

/** §1.8 — TCL Licence, PAN Card, Aadhar Card. */
export interface OperatorDocuments {
  /** The three §1.8 slots, each flagged with whether anything is filed in it. */
  required: Array<{ key: string; label: string; on_file: boolean }>;
  /** Slots that are offered but never block completeness — today, the photo. */
  optional?: Array<{ key: string; label: string; on_file: boolean }>;
  documents: AttachedDocument[];
  missing: Array<{ key: string; label: string }>;
  complete: boolean;
}
