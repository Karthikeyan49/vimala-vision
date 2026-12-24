import { useEffect, useRef, useState, type ReactNode } from "react";
import { BedDouble, Cable, Factory, ImageIcon, Layers, Scissors, Shirt, ShoppingCart, Shuffle, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Link } from "react-router-dom";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormSummary } from "@/components/erp/FormSections";
import { PartyPicker, SchoolSelect, VariantPicker } from "@/components/erp/Pickers";
import { Field } from "@/components/raymond/Field";
import { ChoiceChips, CodeInput, FieldGroup, MoneyInput, NumberStepper, PercentInput, ReadonlyValue, SegmentedControl, SuggestSelect, SwitchRow, type Choice } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { api } from "@/lib/api/admin";
import { apiFetch, newIdempotencyKey } from "@/lib/api/client";
import { inr } from "@/lib/format";
import { errorMessage } from "@/lib/api/errors";
import { filesApi, preparePhoto } from "@/lib/api/files";
import type { FileEntityType, ItemType } from "@/types/common";
import {
  CATEGORY_CHOICES, CLASS_RANGE_CHOICES, COLOUR_CHOICES, COMPOSITION_CHOICES, FLOOR_CHOICES, GROUP_CHOICES, HSN_CHOICES,
  SECTION_CHOICES, SECTION_GROUP_CHOICES, TYPE_CHOICES, WASH_CARE_CHOICES, seasonChoices,
} from "./itemSuggestions";

/*
 * MD-01 — the new / edit item form. Each choice is a control that fits it: the type and where the
 * item comes from are segmented buttons, sizes are chips (so all the variants are made at once), a
 * hostel essential's quality tiers are chips with a rate under each, GST is a row of the slabs. Fields
 * that do not apply to the chosen type are not shown.
 */

export type Sourcing = "manufactured" | "purchased" | "both";
export type DhobiMark = "none" | "stitch" | "print" | "engrave" | "paint" | "label";
export type Tier = "basic" | "standard" | "premium";
export type IncentiveType = "none" | "pct" | "per_piece";

const ITEM_FILE_ENTITY = "item" as unknown as FileEntityType;
const MAX_ITEM_PHOTO_BYTES = 2 * 1024 * 1024;
const ALLOWED_IMAGE_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);
const ALLOWED_IMAGE_EXT = /\.(jpe?g|png|webp)$/i;

/** What the API returns for a saved item (the parts a picker needs). */
export interface SavedItem { id: number; sku: string; name: string; item_type: ItemType; uom: string; category: string; colour: string | null; school_id: number | null; base_rate: number | null; tax_rate: number | null }

export type Wearer = "boys" | "girls" | "unisex" | "men" | "women";
export interface ItemFormState {
  id?: number;
  version?: number;
  /** Stock has moved: the type and unit are fixed. */
  has_movements?: boolean;
  item_type: ItemType;
  sourcing: Sourcing;
  sku: string;
  name: string;
  print_name: string;
  short_name: string;
  category: string;
  type_label: string;
  item_group: string;
  section_group: string;
  uom: "m" | "pc" | "set";
  colour: string;
  section?: string;
  floor?: string;
  image_path?: string | null;
  image_file_id?: number | null;
  audience?: "general" | "school" | "corporate";
  school_id: number | null;
  /** A corporate client's own product (requiremt2.md 6.3). */
  party_id?: number | null;
  client_name?: string | null;
  wearer?: Wearer | null;
  /** Classes a school product is for: "LKG-5". */
  class_range?: string;
  fabric_width: string;
  gsm: string;
  fabric_composition?: string;
  wash_care?: string;
  season?: string;
  shrinkage_pct?: string;
  defect_notes?: string;
  base_rate: string;
  tax_rate: string;
  hsn_code: string;
  default_margin_pct: string;
  sales_discount_pct: string;
  lock_discount: boolean;
  loyalty_discount_pct: string;
  incentive_type: IncentiveType;
  incentive_value: string;
  stock_tracked: boolean;
  customizable: boolean;
  is_active: boolean;
  /** Brief v2 I5: the brand it is sold under, who made it, and whether it waits for our label after receipt. */
  brand?: string; manufacturer?: string; needs_labelling?: boolean; needs_logo?: boolean; barcode_per_piece?: boolean;
  /** Towels, plates, trunks, books, shoes: how the student's dhobi number is marked before handover. */
  dhobi_mark: DhobiMark;
  dhobi_stitch?: boolean;
  /** New sizes only. Existing variants are updated separately. */
  sizes: string[];
  sizeDetails?: Record<string, { barcode?: string; rate?: string }>;
  /** Chosen tiers → rate typed so far (essentials). */
  tiers: Partial<Record<Tier, string>>;
  /** Tiers that already have a variant (edit): kept, only their rate changes. */
  existing_tiers: Tier[];
  kit_fabric_variant_id: number | null;
  kit_fabric_label: string | null;
  kit_metres: string;
}

// eslint-disable-next-line react-refresh/only-export-components
export const blankItem = (): ItemFormState => ({
  item_type: "garment", sourcing: "manufactured", sku: "", name: "", print_name: "", short_name: "",
  category: "", type_label: "", item_group: "", section_group: "", uom: "pc", colour: "", section: "", floor: "",
  image_path: null, image_file_id: null, school_id: null,
  fabric_width: "", gsm: "", base_rate: "", tax_rate: "5", hsn_code: "",
  default_margin_pct: "", sales_discount_pct: "", lock_discount: false, loyalty_discount_pct: "",
  incentive_type: "none", incentive_value: "",
  stock_tracked: true, customizable: false, is_active: true,
  needs_labelling: false, barcode_per_piece: false, dhobi_mark: "none", dhobi_stitch: false,
  sizes: [], tiers: {}, existing_tiers: [], kit_fabric_variant_id: null, kit_fabric_label: null, kit_metres: "",
});

/** Generate numeric sizes from `from` to `to` by `step` (Item 24: whole numbers only, max 40). */
// eslint-disable-next-line react-refresh/only-export-components
export function generateSizeRange(fromRaw: string | number, toRaw: string | number, stepRaw: string | number): { sizes: string[]; error?: string } {
  const fStr = String(fromRaw).trim();
  const tStr = String(toRaw).trim();
  const sStr = String(stepRaw).trim();
  if (!/^\d+$/.test(fStr) || !/^\d+$/.test(tStr) || !/^\d+$/.test(sStr)) {
    return { sizes: [], error: "Enter whole numbers for From, To and Step" };
  }
  const from = Number(fStr);
  const to = Number(tStr);
  const step = Number(sStr);
  if (step < 1) return { sizes: [], error: "Step must be at least 1" };
  if (to < from) return { sizes: [], error: "To size must be at least From size" };
  const count = Math.floor((to - from) / step) + 1;
  if (count > 40) return { sizes: [], error: "At most 40 sizes can be added at once" };
  const sizes: string[] = [];
  for (let n = from; n <= to; n += step) sizes.push(String(n));
  return { sizes };
}

/** Source detail shape accepted by `copyFromItemDetail` so ItemFormPage and tests can prefill a copied item without cycles. */
export interface CopySourceDetail {
  item: {
    item_type: ItemType;
    sourcing: Sourcing;
    name: string;
    print_name?: string | null;
    category: string;
    type_label?: string | null;
    item_group?: string | null;
    section_group?: string | null;
    uom: "m" | "pc" | "set";
    colour: string | null;
    section: string | null;
    floor: string | null;
    school_id: number | null;
    party_id?: number | null;
    client_name?: string | null;
    wearer?: Wearer | null;
    class_range?: string | null;
    fabric_width: number | null;
    gsm: number | null;
    fabric_composition?: string | null;
    wash_care?: string | null;
    season?: string | null;
    shrinkage_pct?: number | null;
    defect_notes?: string | null;
    base_rate: number | null;
    tax_rate: number | null;
    hsn_code: string | null;
    default_margin_pct?: number | null;
    sales_discount_pct?: number | null;
    lock_discount?: boolean | number | null;
    loyalty_discount_pct?: number | null;
    incentive_type?: IncentiveType | null;
    incentive_value?: number | null;
    stock_tracked: boolean;
    customizable: boolean;
    is_active: boolean;
    brand?: string | null;
    manufacturer?: string | null;
    needs_labelling?: boolean;
    needs_logo?: boolean;
    barcode_per_piece?: boolean;
    dhobi_mark?: DhobiMark;
    dhobi_stitch?: boolean;
    kit_fabric_variant_id: number | null;
    kit_fabric_label: string | null;
    kit_metres: number | null;
  };
  variants: { size: string | null; tier: Tier | null; rate: number | null; is_active: boolean }[];
}

/** Build a blank new-item state prefilled from an existing item (Item 23: clears SKU, short name, barcodes & photo; adds " (copy)" to name). */
// eslint-disable-next-line react-refresh/only-export-components
export function copyFromItemDetail(d: CopySourceDetail): ItemFormState {
  const it = d.item;
  const tiers: Partial<Record<Tier, string>> = {};
  const sizes: string[] = [];
  for (const v of d.variants) {
    if (!v.is_active) continue;
    if (v.tier) tiers[v.tier] = v.rate != null ? String(v.rate) : "";
    if (v.size && !sizes.includes(v.size)) sizes.push(v.size);
  }
  const incType: IncentiveType = it.incentive_type ?? "none";
  return {
    ...blankItem(),
    item_type: it.item_type,
    sourcing: it.sourcing,
    sku: "",
    name: `${it.name} (copy)`,
    print_name: it.print_name ? `${it.print_name} (copy)` : "",
    short_name: "",
    category: it.category,
    type_label: it.type_label ?? "",
    item_group: it.item_group ?? "",
    section_group: it.section_group ?? "",
    uom: it.uom,
    colour: it.colour ?? "",
    section: it.section ?? "",
    floor: it.floor ?? "",
    image_path: null,
    image_file_id: null,
    school_id: it.school_id,
    party_id: it.party_id ?? null,
    client_name: it.client_name ?? null,
    wearer: it.wearer ?? null,
    class_range: it.class_range ?? "",
    fabric_width: it.fabric_width != null ? String(it.fabric_width) : "",
    gsm: it.gsm != null ? String(it.gsm) : "",
    fabric_composition: it.fabric_composition ?? "",
    wash_care: it.wash_care ?? "",
    season: it.season ?? "",
    shrinkage_pct: it.shrinkage_pct?.toString() ?? "",
    defect_notes: it.defect_notes ?? "",
    base_rate: it.base_rate != null ? String(it.base_rate) : "",
    tax_rate: it.tax_rate != null ? String(it.tax_rate) : "",
    hsn_code: it.hsn_code ?? "",
    default_margin_pct: it.default_margin_pct != null ? String(it.default_margin_pct) : "",
    sales_discount_pct: it.lock_discount ? "" : (it.sales_discount_pct != null ? String(it.sales_discount_pct) : ""),
    lock_discount: !!it.lock_discount,
    loyalty_discount_pct: it.loyalty_discount_pct != null ? String(it.loyalty_discount_pct) : "",
    incentive_type: incType,
    incentive_value: incType !== "none" && it.incentive_value != null ? String(it.incentive_value) : "",
    stock_tracked: it.stock_tracked,
    customizable: it.customizable,
    is_active: true,
    brand: it.brand ?? "",
    manufacturer: it.manufacturer ?? "",
    needs_labelling: !!it.needs_labelling,
    needs_logo: !!it.needs_logo,
    barcode_per_piece: !!it.barcode_per_piece,
    dhobi_mark: it.dhobi_mark ?? (it.dhobi_stitch ? "stitch" : "none"),
    dhobi_stitch: (it.dhobi_mark && it.dhobi_mark !== "none") || !!it.dhobi_stitch,
    sizes: it.item_type === "fabric" || it.item_type === "essential" ? [] : sizes,
    tiers: it.item_type === "essential" ? tiers : {},
    existing_tiers: [],
    kit_fabric_variant_id: it.kit_fabric_variant_id,
    kit_fabric_label: it.kit_fabric_label,
    kit_metres: it.kit_metres != null ? String(it.kit_metres) : "",
  };
}

const TYPES: Choice<ItemType>[] = [
  { value: "fabric", label: "Fabric · metres", icon: Layers, hint: "Rolls of cloth, counted in metres" },
  { value: "garment", label: "Uniform · pieces", icon: Shirt, hint: "Shirts, pants, pinafores — one variant per size" },
  { value: "cut_kit", label: "Cut kit · sets", icon: Scissors, hint: "Cut pieces sold or sent to a unit, counted in sets" },
  { value: "accessory", label: "Accessory", icon: Cable, hint: "Belts, ties, buttons, lace …" },
  { value: "essential", label: "Hostel essential", icon: BedDouble, hint: "Bed, pillow, towel, plates … in Basic / Standard / Premium" },
];
// eslint-disable-next-line react-refresh/only-export-components
export const UOM_FOR: Record<ItemType, "m" | "pc" | "set"> = { fabric: "m", garment: "pc", cut_kit: "set", accessory: "pc", essential: "pc" };
const UNIT_WORDS: Record<string, string> = { m: "metres (m)", pc: "pieces (pcs)", set: "sets" };

const SOURCING: Choice<Sourcing>[] = [
  { value: "manufactured", label: "Manufactured", icon: Factory, hint: "We cut and stitch it (or give it to a unit)" },
  { value: "purchased", label: "Purchased", icon: ShoppingCart, hint: "Bought ready-made from a supplier" },
  { value: "both", label: "Both", icon: Shuffle, hint: "Sometimes made, sometimes bought in" },
];
const DHOBI_MARKS: Choice<DhobiMark>[] = [
  { value: "none", label: "None" },
  { value: "stitch", label: "Stitch" },
  { value: "print", label: "Print" },
  { value: "engrave", label: "Engrave" },
  { value: "paint", label: "Paint" },
  { value: "label", label: "Label" },
];

const TIERS: { value: Tier; label: string; quality: string }[] = [
  { value: "basic", label: "Basic", quality: "low" },
  { value: "standard", label: "Standard", quality: "medium" },
  { value: "premium", label: "Premium", quality: "high" },
];

const SCHOOL_SIZES = Array.from({ length: 13 }, (_, i) => String(20 + i * 2)); // 20, 22 … 44
const LETTER_SIZES = ["S", "M", "L", "XL", "XXL"];
const FREE = "Free size";
const GST_SLABS = [0, 5, 12, 18, 28];

type SavedValues = Record<"colours" | "sections" | "floors" | "type_labels" | "item_groups" | "section_groups" | "brands" | "manufacturers" | "seasons" | "fabric_compositions" | "hsn_codes" | "class_ranges", string[]>;
const NO_SAVED_VALUES: SavedValues = { colours: [], sections: [], floors: [], type_labels: [], item_groups: [], section_groups: [], brands: [], manufacturers: [], seasons: [], fabric_compositions: [], hsn_codes: [], class_ranges: [] };

/** Add a wash-care phrase to the note, or take it out when it is already there. */
// eslint-disable-next-line react-refresh/only-export-components
export function toggleCare(note: string, phrase: string): string {
  const parts = note.split(",").map((p) => p.trim()).filter(Boolean);
  const has = parts.some((p) => p.toLowerCase() === phrase.toLowerCase());
  return (has ? parts.filter((p) => p.toLowerCase() !== phrase.toLowerCase()) : [...parts, phrase]).join(", ");
}

/** New / edit item (Items screen, and "+ New item" in an item dropdown). onDone gets the saved item. */
/** What a folded group holds, in one line; "Nothing filled in" tells the reader it can be skipped. */
const filled = (...v: (string | null | undefined | false | 0)[]) => v.filter(Boolean).join(" · ") || "Nothing filled in (optional)";

/** A code from the name ("Vidya Vikas shirt, white" → "VIDY-VIKA-SHIR-WHIT"), so nobody has to invent one. */
// eslint-disable-next-line react-refresh/only-export-components
export const skuFromName = (name: string) => name.toUpperCase().replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter(Boolean).slice(0, 5).map((w) => (/\d/.test(w) ? w : w.slice(0, 4))).join("-");

export function ItemFormDialog({ form, setForm, editId, onDone, title, topSlot, existingSizes = [] }: {
  form: ItemFormState;
  setForm: (f: ItemFormState | null) => void;
  editId: number | null;
  onDone: (item: SavedItem) => void;
  title?: string;
  topSlot?: ReactNode;
  existingSizes?: { id: number; size: string | null; barcode: string | null; rate: number | null; size_rate?: number | null }[];
}) {
  const { itemCategories } = useReference();
  const { can } = useAuth();
  const canPrice = can("prices.manage");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [custom, setCustom] = useState("");
  const [rangeFrom, setRangeFrom] = useState("");
  const [rangeTo, setRangeTo] = useState("");
  const [rangeStep, setRangeStep] = useState("2");
  const [rangeError, setRangeError] = useState<string | null>(null);
  /** What has been saved on items before, for the suggestion dropdowns. */
  const [places, setPlaces] = useState<SavedValues>(NO_SAVED_VALUES);
  const [pendingPhoto, setPendingPhoto] = useState<{ file: File; previewUrl: string } | null>(null);
  const [removePhoto, setRemovePhoto] = useState(false);
  const [existingThumbUrl, setExistingThumbUrl] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    apiFetch<{ summary?: Partial<SavedValues> }>("/items?per_page=25")
      .then((r) => {
        if (alive && r.summary) setPlaces({ ...NO_SAVED_VALUES, ...r.summary });
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    let alive = true;
    if (!form.image_file_id || removePhoto || pendingPhoto) {
      setExistingThumbUrl(null);
      return;
    }
    filesApi.cachedUrl(form.image_file_id, "thumb")
      .then((u) => { if (alive) setExistingThumbUrl(u); })
      .catch(() => { if (alive) setExistingThumbUrl(null); });
    return () => { alive = false; };
  }, [form.image_file_id, removePhoto, pendingPhoto]);

  useEffect(() => () => {
    if (pendingPhoto?.previewUrl) URL.revokeObjectURL(pendingPhoto.previewUrl);
  }, [pendingPhoto]);

  const t = form.item_type;
  const audience = form.audience ?? (form.school_id ? "school" : form.party_id ? "corporate" : "general");
  const set = (patch: Partial<ItemFormState>) => setForm({ ...form, ...patch });

  const pickPhoto = (f: File | undefined) => {
    setPhotoError(null);
    if (!f) return;
    if (!ALLOWED_IMAGE_MIME.has(f.type) && !ALLOWED_IMAGE_EXT.test(f.name)) {
      setPhotoError("Choose a JPG, PNG or WebP image");
      return;
    }
    if (f.size > MAX_ITEM_PHOTO_BYTES) {
      setPhotoError("Photo must be 2 MB or smaller");
      return;
    }
    const url = URL.createObjectURL(f);
    setPendingPhoto((prev) => {
      if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return { file: f, previewUrl: url };
    });
    setRemovePhoto(false);
  };

  const setType = (type: ItemType) => {
    const canMark = type === "essential" || type === "garment" || type === "accessory";
    const mark: DhobiMark = canMark ? (form.dhobi_mark ?? (form.dhobi_stitch ? "stitch" : "none")) : "none";
    set({
      item_type: type, uom: type === "accessory" ? form.uom : UOM_FOR[type],
      // Accessories are always bought from suppliers; hostel essentials default to purchased; moving back resets to made.
      sourcing: type === "accessory" ? "purchased"
        : type === "essential" && form.sourcing === "manufactured" ? "purchased"
        : type !== "essential" && !editId && (form.item_type === "essential" || form.item_type === "accessory") ? "manufactured"
        : form.sourcing,
      tax_rate: !editId && type === "essential" && form.tax_rate === "5" ? "12" : form.tax_rate,
      sizes: type === "garment" || type === "cut_kit" || type === "accessory" ? form.sizes : [],
      barcode_per_piece: type === "fabric" ? false : form.barcode_per_piece,
      dhobi_mark: mark,
      dhobi_stitch: mark !== "none",
    });
  };

  // In edit, the type is fixed once stock has moved, and an essential never turns into another type (or the reverse).
  const typeChoices = TYPES.map((o) => ({ ...o, disabled: !!editId && (form.has_movements || (o.value === "essential") !== (t === "essential")) && o.value !== t }));

  const takenSizes = new Set(existingSizes.flatMap((v) => v.size ? [v.size.toLowerCase()] : []));
  const sizeOptions = [...new Set([...SCHOOL_SIZES, ...LETTER_SIZES, FREE, ...form.sizes])];
  const addSizes = (sizes: string[]) => {
    const normalized = new Set([...takenSizes, ...form.sizes.map((size) => size.toLowerCase())]);
    const added = sizes.filter((size) => {
      const key = size.toLowerCase();
      if (normalized.has(key)) return false;
      normalized.add(key);
      return true;
    });
    set({ sizes: [...form.sizes, ...added] });
  };
  const setSizeDetails = (size: string, details: { barcode?: string; rate?: string }) => {
    set({ sizeDetails: { ...form.sizeDetails, [size]: { ...form.sizeDetails?.[size], ...details } } });
  };
  const addCustom = () => {
    const size = custom.trim();
    if (size && size.length <= 20) addSizes([size]);
    setCustom("");
  };
  const addRange = () => {
    const res = generateSizeRange(rangeFrom, rangeTo, rangeStep);
    if (res.error) {
      setRangeError(res.error);
      return;
    }
    setRangeError(null);
    addSizes(res.sizes);
  };
  const chosenTiers = TIERS.filter((x) => form.tiers[x.value] !== undefined);
  const careNote = form.wash_care ?? "";
  const care = WASH_CARE_CHOICES.filter((c) => careNote.split(",").some((p) => p.trim().toLowerCase() === c.toLowerCase()));
  const gst = Number(form.tax_rate);
  const slabs = Number.isFinite(gst) && form.tax_rate !== "" && !GST_SLABS.includes(gst) ? [...GST_SLABS, gst].sort((a, b) => a - b) : GST_SLABS;
  /** Without the right to set prices there is no price box; the column stays only to show prices already saved. */
  const showPrices = canPrice || existingSizes.some((v) => (v.size_rate ?? v.rate) != null);
  const showSizes = t === "garment" || t === "cut_kit" || t === "accessory";
  const shownPhotoUrl = pendingPhoto?.previewUrl ?? (!removePhoto ? existingThumbUrl : null);

  return (
    <FormDialog open onOpenChange={(o) => !o && setForm(null)} title={title ?? (editId ? `Edit ${form.sku}` : "New item")} size="lg" submitLabel={editId ? "Save item" : "Create item"}
      onFieldErrors={setErrors}
      summary={<FormSummary rows={[
        { label: "Item", value: form.name || "—" },
        { label: "SKU", value: form.sku || "—" },
        { label: t === "essential" ? "Quality tiers" : "Sizes", value: t === "essential" ? chosenTiers.length : existingSizes.length + form.sizes.length },
        { label: "GST", value: form.tax_rate === "" ? "—" : `${form.tax_rate}%` },
      ]} />}
      description="The item type and unit are fixed after stock moves."
      onSubmit={async ({ idempotencyKey }) => {
        const mark: DhobiMark = t === "essential" || t === "garment" || t === "accessory" ? (form.dhobi_mark ?? (form.dhobi_stitch ? "stitch" : "none")) : "none";
        const body: Record<string, unknown> = {
          item_type: t, sourcing: t === "accessory" ? "purchased" : form.sourcing, sku: form.sku, name: form.name,
          print_name: form.print_name.trim() || null, short_name: form.short_name.trim() || null,
          category: form.category, type_label: form.type_label.trim() || null, item_group: form.item_group.trim() || null, section_group: form.section_group.trim() || null,
          uom: form.uom, colour: form.colour || null,
          section: form.section?.trim() || null, floor: form.floor?.trim() || null,
          school_id: form.school_id || null, party_id: form.school_id ? null : form.party_id || null,
          wearer: t === "garment" || t === "cut_kit" ? form.wearer ?? null : null, class_range: (t === "garment" || t === "cut_kit") && form.school_id ? form.class_range || null : null, tax_rate: form.tax_rate === "" ? null : form.tax_rate, hsn_code: form.hsn_code || null,
          default_margin_pct: form.default_margin_pct === "" ? null : form.default_margin_pct,
          sales_discount_pct: form.lock_discount || form.sales_discount_pct === "" ? null : form.sales_discount_pct,
          lock_discount: form.lock_discount,
          loyalty_discount_pct: form.loyalty_discount_pct === "" ? null : form.loyalty_discount_pct,
          incentive_type: form.incentive_type,
          incentive_value: form.incentive_type === "none" ? null : (form.incentive_value === "" ? null : form.incentive_value),
          stock_tracked: form.stock_tracked, customizable: form.customizable, is_active: form.is_active, version: form.version,
          brand: form.brand?.trim() || null, manufacturer: form.manufacturer?.trim() || null, needs_logo: t === "garment" && !!form.needs_logo, needs_labelling: t !== "fabric" && !!form.needs_labelling,
          barcode_per_piece: t !== "fabric" && !!form.barcode_per_piece, dhobi_mark: mark, dhobi_stitch: mark !== "none",
          fabric_composition: form.fabric_composition?.trim() || null,
          wash_care: form.wash_care?.trim() || null,
          season: form.season?.trim() || null,
          shrinkage_pct: form.shrinkage_pct || null,
          defect_notes: form.defect_notes?.trim() || null,
        };
        if (t !== "essential") body.base_rate = form.base_rate === "" ? null : form.base_rate;
        if (t === "fabric") { body.fabric_width = form.fabric_width === "" ? null : form.fabric_width; body.gsm = form.gsm === "" ? null : form.gsm; }
        if (t === "cut_kit") { body.kit_fabric_variant_id = form.kit_fabric_variant_id; body.kit_metres = form.kit_metres === "" ? null : form.kit_metres; }
        if (showSizes) body.sizes = form.sizes.map((size) => {
          const details = form.sizeDetails?.[size];
          const barcode = details?.barcode?.trim();
          const rate = canPrice ? details?.rate : undefined;
          return barcode || rate ? { size, ...(barcode ? { barcode } : {}), ...(rate ? { rate: Number(rate) } : {}) } : size;
        });
        if (t === "essential") body.tiers = chosenTiers.map((x) => ({ tier: x.value, rate: form.tiers[x.value] ?? "" }));
        const r = editId ? await api.put<SavedItem>(`/items/${editId}`, body, { idempotencyKey }) : await api.post<SavedItem>("/items", body, { idempotencyKey });
        if (pendingPhoto) {
          try {
            let uploadFile: File = pendingPhoto.file;
            let thumb: Blob | null = null;
            try {
              const prep = await preparePhoto(pendingPhoto.file);
              if (prep.file.size <= MAX_ITEM_PHOTO_BYTES) {
                uploadFile = prep.file;
                thumb = prep.thumb;
              }
            } catch { /* fall back to original validated file */ }
            await filesApi.upload({
              entityType: ITEM_FILE_ENTITY,
              entityId: r.data.id,
              kind: "photo",
              file: uploadFile,
              thumb,
              idempotencyKey: newIdempotencyKey(),
            });
          } catch (e) {
            toast.error(`Item saved, but the photo upload failed: ${errorMessage(e)}`);
          }
        } else if (removePhoto && form.image_file_id) {
          try {
            await filesApi.remove(form.image_file_id);
          } catch (e) {
            toast.error(`Item saved, but removing the photo failed: ${errorMessage(e)}`);
          }
        }
        onDone(r.data);
        return r;
      }}>
      {topSlot}
      <FieldGroup title="Item details" icon={Shirt} cols={2}>
        <Field label="Item type" required className="sm:col-span-2" error={errors.item_type}>
          <SegmentedControl<ItemType> ariaLabel="Item type" value={t} onChange={setType} options={typeChoices} />
        </Field>
        <Field label="Item name" required error={errors.name}><Input autoFocus value={form.name} onChange={(e) => set({ name: e.target.value, ...(!editId && (!form.sku || form.sku === skuFromName(form.name)) ? { sku: skuFromName(e.target.value) } : {}) })} placeholder={t === "essential" ? "Bed, Pillow, Bedsheet, Towel …" : "Vidya Vikas shirt, white"} /></Field>
        <Field label="SKU / code" required error={errors.sku} hint={editId ? "Letters, digits and - _ . /" : "Made from the name; change it if you use your own codes"}><CodeInput value={form.sku} onChange={(v) => set({ sku: v })} extra="-_./" placeholder={t === "essential" ? "e.g. HST-BED" : "e.g. SVM-SHIRT-WHT"} /></Field>
        <Field label="Category / style" required error={errors.category}>
          <SuggestSelect what="category" value={form.category} onChange={(category) => set({ category })} used={itemCategories} suggestions={t === "essential" ? CATEGORY_CHOICES.essential : CATEGORY_CHOICES[t]} clearable={false} placeholder={t === "essential" ? "Choose or type, e.g. Hostel" : "Choose or type, e.g. Shirt"} />
        </Field>
        <Field label="For" className="sm:col-span-2">
          <SegmentedControl ariaLabel="Product for" value={audience}
            onChange={(v) => set({
              audience: v,
              ...(v !== "school" ? { school_id: null, class_range: "" } : {}),
              ...(v !== "corporate" ? { party_id: null, client_name: null } : {}),
            })}
            options={[{ value: "general", label: "General / regular" }, { value: "school", label: "A school" }, { value: "corporate", label: "A corporate client" }]} />
        </Field>
        {audience === "school" && <Field label="School" error={errors.school_id}><SchoolSelect value={form.school_id} onChange={(v) => set({ school_id: v })} placeholder="Choose school" /></Field>}
        {audience === "corporate" && <Field label="Corporate client" error={errors.party_id}><PartyPicker role="institution" value={form.party_id ?? null} selectedLabel={form.client_name} onChange={(p) => set({ party_id: p?.id ?? null, client_name: p?.name ?? null })} placeholder="Search client…" /></Field>}
        <Field label="Colour / pattern" error={errors.colour}>
          <SuggestSelect what="colour" value={form.colour} onChange={(colour) => set({ colour })} used={places.colours} suggestions={COLOUR_CHOICES} />
        </Field>
          <Field label="Unit" required error={errors.uom}>
            {t === "accessory" ? (
              <SegmentedControl ariaLabel="Unit" fullWidth={false} value={form.uom} onChange={(v) => set({ uom: v })}
                options={([{ value: "pc", label: "Pieces" }, { value: "m", label: "Metres" }, { value: "set", label: "Sets" }] satisfies Choice<ItemFormState["uom"]>[]).map((option) => ({ ...option, disabled: !!form.has_movements && option.value !== form.uom }))} />
            ) : (
              <p className="flex h-9 items-center rounded-md border bg-muted/40 px-3 text-sm">{UNIT_WORDS[form.uom]}</p>
            )}
          </Field>
          <Field label="Source" required error={errors.sourcing}>
            {t === "accessory" ? (
              <ReadonlyValue>Bought from suppliers</ReadonlyValue>
            ) : (
              <SegmentedControl<Sourcing> ariaLabel="Sourcing" value={form.sourcing} onChange={(v) => set({ sourcing: v })} options={SOURCING} />
            )}
          </Field>
      </FieldGroup>

      {t === "cut_kit" && (
        <FieldGroup title="Cut kit" cols={2}>
          <Field label="Cut from fabric" required error={errors.kit_fabric_variant_id}>
            <VariantPicker value={form.kit_fabric_variant_id} onChange={(v) => set({ kit_fabric_variant_id: v?.id ?? null, kit_fabric_label: v?.label ?? form.kit_fabric_label })} types={["fabric"]} selectedLabel={form.kit_fabric_label} />
          </Field>
          <Field label="Metres per set" required error={errors.kit_metres}><NumberStepper uom="m" step={0.1} value={form.kit_metres} onChange={(v) => set({ kit_metres: v })} /></Field>
        </FieldGroup>
      )}

      {showSizes && (
        <FieldGroup title="Sizes" icon={Layers} cols={1}>
          {editId && existingSizes.length > 0 && <Link className="text-sm text-primary hover:underline" to={`/inventory/items/${editId}`}>Edit saved sizes on the item page</Link>}
          <div className="space-y-2">
            <div className="flex flex-wrap gap-2 text-xs">
              <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => addSizes(SCHOOL_SIZES)}>School sizes 20–44</Button>
              <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => addSizes(LETTER_SIZES)}>S – XXL</Button>
              <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={takenSizes.has(FREE.toLowerCase())} onClick={() => set({ sizes: [FREE] })}>Free size</Button>
              <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => set({ sizes: [] })}>Clear</Button>
            </div>
            <ChoiceChips multiple value={form.sizes} onChange={(v) => set({ sizes: v as string[] })} options={sizeOptions.map((s) => ({ value: s, label: s, disabled: takenSizes.has(s.toLowerCase()) || (!form.sizes.includes(s) && form.sizes.some((size) => size.toLowerCase() === s.toLowerCase())) }))} />
            <div className="flex flex-wrap items-center gap-2">
              <Input data-own-enter="" className="h-8 w-40" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="Another size…" aria-label="Another size"
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); addCustom(); } }} />
              <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={addCustom}>Add size</Button>
              {!editId && <span className="text-xs text-muted-foreground">{form.sizes.length ? `${form.sizes.length} variants will be made` : "No size: one variant for the item"}</span>}
            </div>
            <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/20 px-2.5 py-2 text-xs">
              <span className="font-medium text-foreground">Add a range</span>
              <Input className="h-7 w-24" inputMode="numeric" value={rangeFrom} onChange={(e) => setRangeFrom(e.target.value)} placeholder="From (20)" aria-label="Size range from" />
              <span className="text-muted-foreground">to</span>
              <Input className="h-7 w-24" inputMode="numeric" value={rangeTo} onChange={(e) => setRangeTo(e.target.value)} placeholder="To (40)" aria-label="Size range to" />
              <span className="text-muted-foreground">step</span>
              <Input className="h-7 w-16" inputMode="numeric" value={rangeStep} onChange={(e) => setRangeStep(e.target.value)} placeholder="2" aria-label="Size range step" />
              <Button type="button" size="sm" variant="outline" className="h-7 px-2.5 text-xs" onClick={addRange}>Add range</Button>
              {rangeError && <span className="text-destructive">{rangeError}</span>}
            </div>
          </div>
          {(form.sizes.length > 0 || existingSizes.length > 0) && <table className="w-full table-fixed border-collapse text-sm">
            <thead className="bg-muted/50 text-muted-foreground">
              <tr>
                <th scope="col" className="w-1/5 p-2 text-left font-medium">Size</th>
                <th scope="col" className="p-2 text-left font-medium">Barcode</th>
                {showPrices && <th scope="col" className="p-2 text-right font-medium">Selling price</th>}
              </tr>
            </thead>
            <tbody>
              {existingSizes.map((v) => <tr key={v.id} className="border-b">
                <th scope="row" className="break-words p-2 text-left font-medium">{v.size}</th>
                <td className="break-all p-2">{v.barcode || "—"}</td>
                {showPrices && <td className="break-words p-2 text-right tabular-nums">{(v.size_rate ?? v.rate) != null ? inr(v.size_rate ?? v.rate) : "—"}</td>}
              </tr>)}
              {form.sizes.map((size, index) => <tr key={size} className="border-b">
                <th scope="row" className="break-words p-2 text-left font-medium">{size}{errors[`sizes.${index}`] && <span className="block text-xs text-destructive">{errors[`sizes.${index}`]}</span>}</th>
                <td className="p-2 align-top">
                  <Input aria-label={`Barcode for size ${size}`} value={form.sizeDetails?.[size]?.barcode ?? ""} maxLength={60} placeholder="Add later" onChange={(e) => setSizeDetails(size, { barcode: e.target.value })} />
                  {errors[`sizes.${index}.barcode`] && <span className="text-xs text-destructive">{errors[`sizes.${index}.barcode`]}</span>}
                </td>
                {showPrices && <td className="p-2 text-right align-top">{canPrice ? <MoneyInput aria-label={`Selling price for size ${size}`} value={form.sizeDetails?.[size]?.rate ?? ""} onChange={(rate) => setSizeDetails(size, { rate })} /> : "—"}
                  {errors[`sizes.${index}.rate`] && <span className="text-xs text-destructive">{errors[`sizes.${index}.rate`]}</span>}
                </td>}
              </tr>)}
            </tbody>
          </table>}
          {errors.sizes && <p className="text-xs text-destructive">{errors.sizes}</p>}
        </FieldGroup>
      )}

      {t === "essential" && (
        <FieldGroup title="Quality & rate" hint="each tier is a variant with its own selling rate; pick one or all three" cols={1}>
          <Field label="Quality tiers" required error={errors.tiers}>
            <ChoiceChips multiple value={Object.keys(form.tiers) as Tier[]} onChange={(v) => {
              const keep = new Set(v as Tier[]);
              set({ tiers: Object.fromEntries(TIERS.filter((x) => keep.has(x.value)).map((x) => [x.value, form.tiers[x.value] ?? ""])) });
            }} options={TIERS.map((x) => ({ value: x.value, label: `${x.label} · ${x.quality}`, disabled: form.existing_tiers.includes(x.value), hint: form.existing_tiers.includes(x.value) ? "Already made — change its rate below" : undefined }))} />
          </Field>
          {!!chosenTiers.length && (
            <div className="grid gap-3 sm:grid-cols-3">
              {chosenTiers.map((x, i) => {
                const err = Object.entries(errors).find(([k]) => k.startsWith("tiers.") && k.endsWith("rate") && Number(k.split(".")[1]) === i)?.[1];
                return (
                  <Field key={x.value} label={`${x.label} rate`} required error={err}>
                    <MoneyInput value={form.tiers[x.value] ?? ""} onChange={(v) => set({ tiers: { ...form.tiers, [x.value]: v } })} />
                  </Field>
                );
              })}
            </div>
          )}
        </FieldGroup>
      )}

      <FieldGroup title="GST" cols={2}>
        <Field label="GST %" error={errors.tax_rate}>
          <ChoiceChips value={form.tax_rate === "" ? null : String(Number(form.tax_rate))} onChange={(v) => set({ tax_rate: String(v) })} options={slabs.map((s) => ({ value: String(s), label: `${s}%` }))} />
        </Field>
        <Field label="HSN code" error={errors.hsn_code} hint="Search by number or goods; confirm with your accountant"><SuggestSelect what="HSN code" value={form.hsn_code} onChange={(hsn_code) => set({ hsn_code })} used={places.hsn_codes} suggestions={HSN_CHOICES} clean={(v) => (/^[\d\s]*$/.test(v) ? v.replace(/\D/g, "") : "")} maxLength={8} placeholder="Choose or type, e.g. 6205" /></Field>
      </FieldGroup>

      <FieldGroup title="More details" cols={2} collapsible summary="Names, fabric, price and stock settings"
        forceOpen={Object.keys(errors).some((key) => !/^(item_type|sourcing|name|sku|category|school_id|party_id|colour|uom|sizes|tiers|kit_fabric_variant_id|kit_metres|tax_rate|hsn_code)(\.|$)/.test(key)) || !!photoError}>
        {t !== "essential" && <Field label="Base rate" error={errors.base_rate} hint="Used when no price rule applies"><MoneyInput value={form.base_rate} onChange={(v) => set({ base_rate: v })} /></Field>}
        {(t === "garment" || t === "cut_kit") && <>
          <Field label="Worn by" error={errors.wearer} hint="None chosen = anyone"><ChoiceChips allowClear value={form.wearer ?? ""} onChange={(v) => set({ wearer: (v || null) as Wearer | null })}
            options={[{ value: "boys", label: "Boys" }, { value: "girls", label: "Girls" }, { value: "unisex", label: "Boys and girls" }, { value: "men", label: "Men" }, { value: "women", label: "Women" }]} /></Field>
          {form.school_id && <Field label="Classes" error={errors.class_range} hint="e.g. LKG-UKG, 1-5 (the pattern can narrow it)"><SuggestSelect what="classes" value={form.class_range} onChange={(class_range) => set({ class_range })} used={places.class_ranges} suggestions={CLASS_RANGE_CHOICES} maxLength={80} placeholder="All classes" /></Field>}
        </>}
        {t === "fabric" && <>
          <Field label="Width (inches)" error={errors.fabric_width}><NumberStepper allowDecimal step={0.5} uom="in" value={form.fabric_width ?? ""} onChange={(v) => set({ fabric_width: v })} placeholder="58" /></Field>
          <Field label="GSM (weight)" error={errors.gsm}><NumberStepper allowDecimal step={5} uom="gsm" value={form.gsm ?? ""} onChange={(v) => set({ gsm: v })} placeholder="140" /></Field>
        </>}
        <div className="space-y-3 sm:col-span-2">
      <FieldGroup title="More names and shelf place" cols={2} collapsible summary={filled(form.print_name, form.short_name, form.type_label, form.item_group, form.section_group, form.section, form.floor)}
        forceOpen={["print_name", "short_name", "type_label", "item_group", "section_group", "section", "floor"].some((k) => errors[k])}>
        <Field label="Print name" error={errors.print_name} hint="On the bill and the sticker"><Input value={form.print_name} maxLength={120} onChange={(e) => set({ print_name: e.target.value })} placeholder="Shorter name on receipts & barcode stickers" /></Field>
        <Field label="Short name" error={errors.short_name} hint="For quick search & compact lists"><Input value={form.short_name} maxLength={40} onChange={(e) => set({ short_name: e.target.value })} placeholder="e.g. VV SHIRT WHT" /></Field>
        <Field label="Type" error={errors.type_label} hint="e.g. Full sleeve, Regular, Slim">
          <SuggestSelect what="type" value={form.type_label} onChange={(type_label) => set({ type_label })} used={places.type_labels} suggestions={TYPE_CHOICES[t]} />
        </Field>
        <Field label="Group" error={errors.item_group} hint="Items you sell together">
          <SuggestSelect what="group" value={form.item_group} onChange={(item_group) => set({ item_group })} used={places.item_groups} suggestions={GROUP_CHOICES} />
        </Field>
        <Field label="Section group" error={errors.section_group} hint="Above section (e.g. Readymades, Fabrics)">
          <SuggestSelect what="section group" value={form.section_group} onChange={(section_group) => set({ section_group })} used={places.section_groups} suggestions={SECTION_GROUP_CHOICES} />
        </Field>
        <Field label="Section" error={errors.section} hint="Optional rack or department">
          <SuggestSelect what="section" value={form.section} onChange={(section) => set({ section })} used={places.sections} suggestions={SECTION_CHOICES} />
        </Field>
        <Field label="Floor" error={errors.floor} hint="Optional floor">
          <SuggestSelect what="floor" value={form.floor} onChange={(floor) => set({ floor })} used={places.floors} suggestions={FLOOR_CHOICES} maxLength={40} />
        </Field>
        <span className="hidden sm:block" />
      </FieldGroup>

      <FieldGroup title="Cloth, season and wash care" cols={2} collapsible summary={filled(form.fabric_composition, form.season, form.shrinkage_pct && `shrinks ${form.shrinkage_pct}%`, form.wash_care)}
        forceOpen={["fabric_composition", "season", "shrinkage_pct", "wash_care", "defect_notes"].some((k) => errors[k])}>
        <Field label="Fabric composition / blend" error={errors.fabric_composition}>
          <SuggestSelect what="composition" value={form.fabric_composition} onChange={(fabric_composition) => set({ fabric_composition })} used={places.fabric_compositions} suggestions={COMPOSITION_CHOICES} maxLength={160} />
        </Field>
        <Field label="Season" error={errors.season}>
          <SuggestSelect what="season" value={form.season} onChange={(season) => set({ season })} used={places.seasons} suggestions={seasonChoices()} />
        </Field>
        <Field label="Shrinkage" error={errors.shrinkage_pct}><PercentInput max={100} value={form.shrinkage_pct ?? ""} onChange={(shrinkage_pct) => set({ shrinkage_pct })} /></Field>
        <div className="space-y-2 sm:col-span-2">
          <Field label="Wash care" error={errors.wash_care}><Textarea rows={2} value={form.wash_care ?? ""} onChange={(e) => set({ wash_care: e.target.value })} placeholder="Pick below, or type" /></Field>
          <ChoiceChips multiple ariaLabel="Common wash care" value={care} options={WASH_CARE_CHOICES.map((c) => ({ value: c, label: c }))}
            onChange={(v) => {
              const next = v as string[];
              const pressed = WASH_CARE_CHOICES.find((c) => care.includes(c) !== next.includes(c));
              if (pressed) set({ wash_care: toggleCare(careNote, pressed) });
            }} />
        </div>
        <Field label="Defect notes" className="sm:col-span-2" error={errors.defect_notes}><Textarea rows={2} value={form.defect_notes ?? ""} onChange={(e) => set({ defect_notes: e.target.value })} /></Field>
      </FieldGroup>

      <FieldGroup title="Discounts and incentive" cols={2} collapsible summary={filled(form.default_margin_pct && `margin ${form.default_margin_pct}%`, form.sales_discount_pct && `counter discount ${form.sales_discount_pct}%`, form.loyalty_discount_pct && `loyalty ${form.loyalty_discount_pct}%`, form.incentive_value && `incentive ${form.incentive_value}`)}
        forceOpen={["default_margin_pct", "sales_discount_pct", "loyalty_discount_pct", "incentive_type", "incentive_value"].some((k) => errors[k])}>
        <Field label="Default margin % (receipts)" error={errors.default_margin_pct} hint="Optional starting margin on goods receipts">
          <PercentInput max={1000} value={form.default_margin_pct} onChange={(v) => set({ default_margin_pct: v })} />
        </Field>
        <Field label="Counter discount %" error={errors.sales_discount_pct} hint={form.lock_discount ? "Locked off for this item" : "Default counter discount %"}>
          <PercentInput max={100} disabled={form.lock_discount} value={form.sales_discount_pct} onChange={(v) => set({ sales_discount_pct: v })} />
        </Field>
        <SwitchRow label="No discount on this item" hint="Blocks line and bill discounts at the counter" checked={form.lock_discount}
          onChange={(v) => set({ lock_discount: v, sales_discount_pct: v ? "" : form.sales_discount_pct })} />
        <Field label="Loyalty card discount %" error={errors.loyalty_discount_pct} hint="Extra discount % for loyalty card holders">
          <PercentInput max={100} value={form.loyalty_discount_pct} onChange={(v) => set({ loyalty_discount_pct: v })} />
        </Field>
        <Field label="Salesman incentive" error={errors.incentive_type}>
          <SegmentedControl<IncentiveType> ariaLabel="Salesman incentive" value={form.incentive_type}
            onChange={(v) => set({ incentive_type: v, incentive_value: v === "none" ? "" : form.incentive_value })}
            options={[{ value: "none", label: "None" }, { value: "pct", label: "% of sale" }, { value: "per_piece", label: "₹ per piece" }]} />
        </Field>
        {form.incentive_type === "pct" && (
          <Field label="Incentive %" required error={errors.incentive_value}>
            <PercentInput max={100} value={form.incentive_value} onChange={(v) => set({ incentive_value: v })} />
          </Field>
        )}
        {form.incentive_type === "per_piece" && (
          <Field label="Incentive per piece" required error={errors.incentive_value}>
            <MoneyInput value={form.incentive_value} onChange={(v) => set({ incentive_value: v })} />
          </Field>
        )}
      </FieldGroup>

      <FieldGroup title="Item photo" hint="One photo per item (JPG, PNG or WebP, ≤ 2 MB)" cols={1} collapsible summary={shownPhotoUrl ? "Has a photo" : "No photo"} forceOpen={!!photoError}>
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-muted/40">
            {shownPhotoUrl
              ? <img src={shownPhotoUrl} alt={form.name || "Item preview"} className="h-full w-full object-cover" />
              : <ImageIcon className="h-6 w-6 text-muted-foreground" />}
          </div>
          <div className="space-y-1.5">
            <input ref={photoInputRef} type="file" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" className="hidden"
              onChange={(e) => { pickPhoto(e.target.files?.[0]); e.target.value = ""; }} />
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => photoInputRef.current?.click()}>
                <Upload className="h-3.5 w-3.5" /> {shownPhotoUrl ? "Replace photo" : "Upload photo"}
              </Button>
              {shownPhotoUrl && (
                <Button type="button" size="sm" variant="destructiveOutline" onClick={() => {
                  if (pendingPhoto?.previewUrl) URL.revokeObjectURL(pendingPhoto.previewUrl);
                  setPendingPhoto(null);
                  setRemovePhoto(true);
                  setPhotoError(null);
                }}>
                  <Trash2 className="h-3.5 w-3.5" /> Remove
                </Button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {pendingPhoto ? `Ready to upload: ${pendingPhoto.file.name}` : removePhoto ? "Photo will be removed when saved" : "Shown in the items list and drawer."}
            </p>
            {photoError && <p className="text-xs text-destructive">{photoError}</p>}
          </div>
        </div>
      </FieldGroup>

      {t !== "fabric" && (
        <FieldGroup title="Brand & labelling" cols={2}>
          <Field label="Sold under brand" error={errors.brand} hint="Our own label, or the maker's"><SuggestSelect what="brand" value={form.brand} onChange={(brand) => set({ brand })} used={places.brands} suggestions={["RV Clothing"]} maxLength={80} /></Field>
          <Field label="Made by" error={errors.manufacturer} hint="The manufacturer; the supplier stays on each receipt"><SuggestSelect what="maker" value={form.manufacturer} onChange={(manufacturer) => set({ manufacturer })} used={places.manufacturers} maxLength={120} placeholder="Choose or type the maker" /></Field>
          <SwitchRow label="Needs our label before sale" hint="Waits in To prepare after it arrives; Mark ready moves it to the shelf" checked={!!form.needs_labelling} onChange={(v) => set({ needs_labelling: v })} />
          {t === "garment" && <SwitchRow label="Logo before sale" hint="Pieces from stitching wait in To prepare until the logo is done" checked={!!form.needs_logo} onChange={(v) => set({ needs_logo: v })} />}
          <SwitchRow label="A barcode for every piece" hint="Each piece gets its own sticker code when it arrives" checked={!!form.barcode_per_piece} onChange={(v) => set({ barcode_per_piece: v })} />
          {(t === "essential" || t === "garment" || t === "accessory") && (
            <div className="sm:col-span-2">
              <Field label="Dhobi number marking" hint="How the student's dhobi number is marked on hostel items before handover">
                <ChoiceChips value={form.dhobi_mark ?? (form.dhobi_stitch ? "stitch" : "none")} onChange={(v) => set({ dhobi_mark: v as DhobiMark, dhobi_stitch: v !== "none" })} options={DHOBI_MARKS} />
              </Field>
            </div>
          )}
        </FieldGroup>
      )}

      <FieldGroup title="Options" cols={2}>
        <SwitchRow label="Stock tracked" hint={t === "cut_kit" ? "Off = cut at the time of sale; the fabric metres are deducted" : "The app keeps a stock count of it"} checked={form.stock_tracked} onChange={(v) => set({ stock_tracked: v })} />
        {t === "garment"
          ? <SwitchRow label="Personalisable" hint="Name, logo or role on the garment" checked={form.customizable} onChange={(v) => set({ customizable: v })} />
          : <span className="hidden sm:block" />}
        <SwitchRow label="Active" hint="Items not in use are hidden when you choose an item" checked={form.is_active} onChange={(v) => set({ is_active: v })} />
      </FieldGroup>
        </div>
      </FieldGroup>
    </FormDialog>
  );
}
