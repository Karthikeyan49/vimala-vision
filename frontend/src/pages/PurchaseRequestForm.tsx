import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { Boxes, Car, ClipboardCheck, HardDrive, Loader2, Plus, Send, Undo2, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { CreatableCombobox } from "@/components/ui/creatable-combobox";
import { AddInventoryItemDialog, type NewItemDraft } from "@/components/AddInventoryItemDialog";
import { DetailPageHeader } from "@/components/DetailPageHeader";
import { ItemCombobox, type ItemChoice } from "@/components/ItemCombobox";
import { UomCombobox } from "@/components/UomCombobox";
import { VendorPicker } from "@/components/VendorPicker";
import { PageLoadingSkeleton } from "@/components/PageLoadingSkeleton";
import { SectionCard } from "@/components/SectionCard";
import { machineApi } from "@/lib/api/mptv/machines";
import { productApi } from "@/lib/api/mptv/products";
import { purchaseOrderApi, purchaseRequestApi } from "@/lib/api/mptv/purchases";
import { vehicleApi } from "@/lib/api/mptv/vehicles";
import { getCompanyProfile, loadCompanyProfile } from "@/lib/companyProfile";
import { FormDialogWrapper } from "@/components/FormDialogWrapper";
import { publishDataChange } from "@/lib/dataRefresh";
import { inr } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { Machine } from "@/types/mptv/machines";
import type { Product } from "@/types/mptv/products";
import type { PurchaseItemKind, PurchaseRequestItem } from "@/types/mptv/purchases";
import type { Vehicle } from "@/types/mptv/vehicles";
import { useUnsavedChanges, useDiscardConfirm } from "@/components/UnsavedChangesGuard";
import { accentOf, SUBJECT, type Accent } from "@/lib/accents";

/**
 * New Purchase Request — a page, not a dialog.
 *
 * A purchase is written off a supplier bill with several lines on it, each
 * carrying a quantity, a unit, an amount and two taxes. That is a table, and a
 * table does not belong in a modal: the old dialog scrolled its own body inside
 * a scrolling page, and adding the fifth line pushed the total out of sight.
 *
 * The page also makes room for the thing the dialog could not do at all —
 * "Add New Item", which brings goods into the system that nobody has bought
 * before, whether that is a drum of cable, a set-top box or a van.
 *
 * Nothing here writes to the catalogue. Every new item travels with its line
 * and is created by the server inside the transaction that saves the request,
 * so abandoning this page leaves nothing behind.
 */

/**
 * What a line is buying, or "" while nobody has said yet.
 *
 * A new line used to arrive as `stock`, so the Type column wore a "Stock" badge
 * on a row that named nothing — the screen asserting a fact about goods that
 * had not been chosen. The kind is a CONSEQUENCE of the item: pick a catalogue
 * entry or type a description and the line is stock; add a machine or a vehicle
 * through the full form and it is that. Until then it is unset, and the column
 * says so by staying blank.
 */
type LineKind = PurchaseItemKind | "";

/**
 * An unset line behaves the way a stock line does — it offers the goods picker
 * and takes a quantity — because that is what it is about to become. Only a
 * machine or a vehicle is a different shape of row.
 */
const isGoodsLine = (kind: LineKind) => kind === "" || kind === "stock";

type Line = {
  /** Stable across re-orders — the index is not, and React would reuse inputs. */
  key: string;
  kind: LineKind;
  /** Stock: the catalogue item chosen, "" when the line names something new. */
  product_id: string;
  product_name: string;
  product?: NewItemDraft["product"];
  /** Machine and vehicle lines: the record, once it exists. */
  machine_id: string;
  machine?: NewItemDraft["machine"];
  vehicle_id: string;
  vehicle?: NewItemDraft["vehicle"];
  /** What to show for a unit that has no catalogue name. */
  label: string;
  quantity: string;
  uom: string;
  /** Price of ONE unit. Amount is this times the quantity. */
  rate: string;
  /**
   * Rate x quantity. Derived, never typed — the Amount cell is read-only, so a
   * line total can never silently disagree with the rate and quantity beside it.
   * Kept on the line (rather than computed only at render) so the tax, the
   * per-line total and the save payload all read one already-rounded figure.
   */
  amount: string;
  /** One rate for the line. Blank is allowed and is not the same as 0. */
  gst_rate: string;
  notes: string;
};

let keySeed = 0;
const newKey = () => `line-${++keySeed}`;

const emptyLine = (): Line => ({
  // Deliberately no kind. See LineKind above — a blank row is not a stock row.
  key: newKey(), kind: "",
  product_id: "", product_name: "", machine_id: "", vehicle_id: "", label: "",
  quantity: "1", uom: "", rate: "", amount: "", gst_rate: "", notes: "",
});

/** "" and "abc" both mean nothing was entered, and nothing is 0. */
const num = (v: string) => Number(v) || 0;

/**
 * What a line comes to before tax.
 *
 * Rate x quantity. This is the multiplication that was missing: Amount used to
 * be typed straight in, and the only thing that ever filled it was the
 * catalogue price of a STOCK item — so a custom unit, an asset or a vehicle
 * line never multiplied by anything.
 */
const lineAmount = (rate: string, quantity: string) => {
  const value = num(rate) * num(quantity);
  return value > 0 ? String(Number(value.toFixed(2))) : "";
};

/** The tax on a line. Blank per cent means no rate recorded, which is no tax. */
const lineTax = (l: { amount: string; gst_rate: string }) =>
  l.gst_rate.trim() === "" ? 0 : Number(((num(l.amount) * num(l.gst_rate)) / 100).toFixed(2));

/**
 * What kind of thing a line is buying.
 *
 * Decorative, not semantic: a machine is not better or worse than stock, so the
 * three are told apart through ACCENTS rather than on the good/bad tokens. The
 * hues are the subject vocabulary — stock is teal wherever stock appears.
 */
const KIND_META: Record<PurchaseItemKind, { label: string; icon: typeof Boxes; accent: Accent }> = {
  stock:   { label: "Stock",   icon: Boxes,     accent: SUBJECT.stock },
  // "Asset" is the word the business uses. The KEY stays `machine`: it is the
  // value stored in purchase_request_items.item_kind on every historical
  // purchase and read by the goods-receipt path, so renaming it would need a
  // data migration for a change nobody can see.
  machine: { label: "Asset",   icon: HardDrive, accent: "violet" },
  vehicle: { label: "Vehicle", icon: Car,       accent: "indigo" },
};

/** The chip classes for a kind, resolved once. */
const kindClass = (kind: PurchaseItemKind) => {
  const a = accentOf(KIND_META[kind].accent);
  return `${a.tile} ${a.icon} ${a.border}`;
};

/**
 * Which screen this is (migration 207). One form, five jobs:
 *
 *  - request-new / request-edit — the requester. Vendor and rates are optional:
 *    whoever raises a request often does not know who sells it or for how much.
 *  - order-new — the purchasing desk placing an order directly.
 *  - confirm — the desk reviewing a submitted request: fix the vendor, rates,
 *    quantities and terms, then confirm it into a PO in one step.
 *  - order-edit — a confirmed order corrected before (or while) goods arrive.
 *
 * The supplier's bill number is NOT asked for when anything is created. It does
 * not exist yet — the vendor issues it when they bill, so it is entered on the
 * goods receipt (or here, on order-edit, once the bill is in hand).
 */
type Mode = "request-new" | "request-edit" | "order-new" | "confirm" | "order-edit";

export default function PurchaseRequestForm() {
  const { id }     = useParams();
  const navigate   = useNavigate();
  const { pathname } = useLocation();
  const editing    = !!id;
  const orderSide  = pathname.startsWith("/inventory/purchases");
  const mode: Mode = !orderSide
    ? (editing ? "request-edit" : "request-new")
    : !editing ? "order-new" : pathname.endsWith("/confirm") ? "confirm" : "order-edit";
  const asOrder    = mode !== "request-new" && mode !== "request-edit";
  const base       = orderSide ? "/inventory/purchases" : "/purchase-requests";

  const [requestDate, setRequestDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [billNo, setBillNo]           = useState("");
  /*
   * The vendor as a record, plus the name as printed on this bill.
   *
   * Both are kept: the id is what the vendor page and the ledger join on, and
   * the name is what the bill actually said — renaming a vendor later must not
   * rewrite the history of an old purchase.
   */
  const [vendorId, setVendorId]       = useState("");
  const [vendor, setVendor]           = useState("");
  const [notes, setNotes]             = useState("");
  const [lines, setLines]             = useState<Line[]>([emptyLine()]);
  const [prNumber, setPrNumber]       = useState("");
  const [poNumber, setPoNumber]       = useState("");
  const [status, setStatus]           = useState("draft");
  const [requestedBy, setRequestedBy] = useState("");
  const [neededBy, setNeededBy]       = useState("");
  /*
   * The order's terms. Prefilled with the default from Settings so the desk
   * edits the real text rather than a blank box; saved as blank (= "follow the
   * default") while it still matches, so changing the default later reaches
   * every order nobody customised.
   */
  const [defaultTerms, setDefaultTerms] = useState(() => getCompanyProfile().purchaseTerms);
  const [terms, setTerms]             = useState<string | null>(null);
  const [reviewNote, setReviewNote]   = useState("");
  const [sendBackOpen, setSendBackOpen] = useState(false);

  const [products, setProducts]   = useState<Product[]>([]);
  // The units a machine or vehicle line can point at. Buying against an asset
  // already on the books is ordinary — a second purchase for the same machine,
  // a replacement part order — and until now those lines could not point at one.
  const [machines, setMachines]   = useState<Machine[]>([]);
  const [vehicles, setVehicles]   = useState<Vehicle[]>([]);
  const [loading, setLoading]     = useState(editing);
  const [saving, setSaving]       = useState(false);
  const [addOpen, setAddOpen]     = useState(false);
  /*
   * Which line asked for "Add a new item with full details…".
   *
   * The dialog is one component shared by every row, so without this its result
   * has nowhere to go but the end of the table — which is what it used to do,
   * leaving the row you opened it from still blank above the one it filled in.
   */
  const [addForKey, setAddForKey] = useState<string | null>(null);

  useEffect(() => {
    if (!asOrder) return;
    loadCompanyProfile().then((p) => setDefaultTerms(p.purchaseTerms)).catch(() => undefined);
  }, [asOrder]);

  useEffect(() => {
    // The requester dropdown is gone, so the employee list is no longer read
    // here — the server stamps the logged-in employee.
    productApi.list({ per_page: "all" }).then((r) => setProducts(r.data ?? [])).catch(() => undefined);
    // Failures are swallowed the same way the catalogue's are: a line can always
    // be filled in with "Add a new … with full details", so an unreachable list
    // degrades the picker rather than blocking the purchase.
    // Assets and vehicles feed the picker as TYPES, not units: the combobox
    // groups these rows by name (assets) and make+model (vehicles) into one
    // pickable item each, so the serial-by-serial duplicates never show. Only
    // real assets are loaded — serial-tracked STOCK (ONTs, boxes) is its own
    // stock item, picked with a quantity, and must not appear here. On-order
    // units are kept in: they only merge into their type, and a type just put on
    // a purchase should still be pickable to buy more of.
    machineApi.list({ inventory_class: "asset", per_page: "all" }).then((r) => setMachines(r.data ?? [])).catch(() => undefined);
    vehicleApi.list({ per_page: "all" }).then((r) => setVehicles(r.data ?? [])).catch(() => undefined);
  }, []);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const res = orderSide ? await purchaseOrderApi.get(id) : await purchaseRequestApi.get(id);
      const pr  = res.data;
      const isOrder = !!pr.po_number || !["draft", "submitted", "rejected"].includes(pr.status);
      // Each screen only opens the stage it is for; anything else goes to the
      // record, which shows what CAN be done with it now.
      const wrongStage =
        (mode === "request-edit" && isOrder) ? "This request is now a purchase order — it is edited under Purchase Orders"
        : (mode === "confirm" && pr.status !== "submitted") ? "Only a submitted request can be confirmed"
        // Maker-checker (migration 208) — the server refuses it too.
        : (mode === "confirm" && pr.raised_by_me) ? "You raised this request, so somebody else has to confirm it"
        : (mode === "order-edit" && pr.raised_by_me && pr.origin !== "order") ? "You raised this request, so changes to its order are made by somebody else"
        : (mode === "order-edit" && !isOrder) ? "This is still a request — review and confirm it first"
        // A received order is the record of what was actually bought. Editing it
        // would rewrite history the goods receipts already agreed with.
        : (pr.status === "purchased") ? "Every item has arrived against this purchase — it can no longer be edited"
        : (mode === "request-edit" && pr.status === "partially_received") ? "Goods have arrived against this request — it can no longer be edited"
        : null;
      if (wrongStage) {
        toast.error(wrongStage);
        navigate(`${base}/${id}`, { replace: true });
        return;
      }
      setPrNumber(pr.pr_number);
      setPoNumber(pr.po_number ?? "");
      setStatus(pr.status);
      setRequestedBy(pr.requested_by_name ?? "");
      setNeededBy(pr.needed_by ?? "");
      setTerms(pr.terms ?? null);
      setReviewNote(mode === "confirm" ? "" : pr.review_note ?? "");

      setRequestDate(pr.request_date);
      setBillNo(pr.bill_no ?? "");
      setVendor(pr.vendor ?? "");
      setVendorId(pr.vendor_id ? String(pr.vendor_id) : "");
      setNotes(pr.notes ?? "");
      setLines(pr.items.length ? pr.items.map((i: PurchaseRequestItem) => ({
        key: newKey(),
        kind: (i.item_kind ?? "stock") as PurchaseItemKind,
        product_id: i.product_id ? String(i.product_id) : "",
        product_name: i.product_name ?? "",
        machine_id: i.machine_id ? String(i.machine_id) : "",
        vehicle_id: i.vehicle_id ? String(i.vehicle_id) : "",
        label: i.product_name ?? "",
        quantity: String(i.quantity),
        uom: i.uom ?? "",
        rate: i.rate != null ? String(i.rate) : "",
        // Amount is rate x quantity, always — recomputed here rather than read
        // from the stored figure, so a line opened for edit shows the same
        // arithmetic the read-only cell will hold.
        amount: lineAmount(i.rate != null ? String(i.rate) : "", String(i.quantity)),
        // "" for an unrated line, never "0" — 0% is a line taxed at nil, and a
        // blank is a line nobody has rated.
        gst_rate: i.gst_rate == null ? "" : String(i.gst_rate),
        notes: i.notes ?? "",
      })) : [emptyLine()]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load the request");
      navigate(base, { replace: true });
    } finally {
      setLoading(false);
    }
  }, [id, navigate, orderSide, mode, base]);

  useEffect(() => { void load(); }, [load]);

  /*
   * §7.4 — the request is a dozen fields and a line-item table, which is the
   * kind of work a mis-click must not throw away.
   *
   * Snapshotted rather than flagged on every keystroke: the fields live in
   * eight separate useStates here, and comparing the whole shape means typing
   * a value and typing it back out again correctly leaves the form clean. The
   * baseline is taken once the load has settled, so arriving on an existing
   * request is not itself an edit.
   */
  const snapshot = JSON.stringify({ requestDate, billNo, vendorId, vendor, notes, lines, neededBy, terms, reviewNote });
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(null);
  useEffect(() => {
    if (!loading && savedSnapshot === null) setSavedSnapshot(snapshot);
  }, [loading, snapshot, savedSnapshot]);

  const dirty = !loading && !saving && savedSnapshot !== null && snapshot !== savedSnapshot;
  useUnsavedChanges(dirty, "purchase-request-form");
  const confirmDiscard = useDiscardConfirm();

  const setLine = (key: string, patch: Partial<Line>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  /**
   * The catalogue rate for whatever this line names — any of the three kinds.
   *
   * It used to look only at `products`, so an asset or a vehicle line never
   * picked up a price even after migration 168 gave both of them one.
   */
  const catalogueRate = (line: Pick<Line, "kind" | "product_id" | "machine_id" | "vehicle_id">) => {
    if (line.kind === "machine") return machines.find((m) => String(m.id) === line.machine_id)?.unit_price ?? 0;
    if (line.kind === "vehicle") return vehicles.find((v) => String(v.id) === line.vehicle_id)?.unit_price ?? 0;
    return products.find((p) => String(p.id) === line.product_id)?.unit_price ?? 0;
  };

  /** The catalogue's GST rate for what this line names, as a form string. */
  const catalogueGst = (line: Pick<Line, "kind" | "product_id" | "machine_id" | "vehicle_id">) => {
    const rate = line.kind === "machine"
      ? machines.find((m) => String(m.id) === line.machine_id)?.gst_rate
      : line.kind === "vehicle"
        ? vehicles.find((v) => String(v.id) === line.vehicle_id)?.gst_rate
        : products.find((p) => String(p.id) === line.product_id)?.gst_rate;
    return rate == null ? "" : String(rate);
  };

  /** Re-derives amount from rate x quantity unless the amount was overridden. */
  const repriced = (line: Line): Line =>
    ({ ...line, amount: lineAmount(line.rate, line.quantity) });

  /**
   * Name what this line is buying — any of the three kinds.
   *
   * Replaces setLineGoods and setLineUnit. The KIND now follows the choice
   * rather than gating it, so picking an asset turns a blank line into an asset
   * line and picking stock turns it back. The Type badge stays blank until this
   * happens: it is a consequence of the item, never an assumption made ahead
   * of it.
   *
   * Switching kind clears the other kinds' ids and drafts. Leaving one behind
   * would send the server both a product and a machine for a single line, and
   * it acts on the kind alone — creating a purchase against a record nobody
   * could see on screen.
   */
  const setLineItem = (key: string, next: ItemChoice) =>
    setLines((ls) => ls.map((l) => {
      if (l.key !== key) return l;

      const line: Line = {
        ...l,
        kind: next.kind,
        label: next.name,
        product_name: next.name,
        product_id: "", machine_id: "", vehicle_id: "",
        product: undefined, machine: undefined, vehicle: undefined,
      };

      if (next.kind === "stock") {
        line.product_id = next.productId;
        // A named catalogue item brings its rate, GST and unit with it — but only
        // into fields nobody has filled in, so re-picking cannot wipe a rate that
        // was corrected off the bill.
        const rate = catalogueRate(line);
        if (!line.rate && rate > 0) line.rate = String(rate);
        if (!line.gst_rate) line.gst_rate = catalogueGst(line);
        if (!line.uom) line.uom = products.find((p) => String(p.id) === next.productId)?.unit ?? "";
      } else {
        // Assets and vehicles are chosen by TYPE, not by picking a serial unit:
        // the picker hands over the type's details and the line creates a fresh
        // placeholder off them (machine_id / vehicle_id stay empty). The units
        // are serialised at receiving. Same "only fill blanks" rule for the rate.
        if (next.kind === "machine") line.machine = next.machine;
        else                          line.vehicle = next.vehicle;
        if (!line.rate && (next.rate ?? 0) > 0) line.rate = String(next.rate);
        if (!line.gst_rate) line.gst_rate = next.gst == null ? "" : String(next.gst);
        if (!line.uom) line.uom = next.uom ?? "";
        // Default to one unit. An asset line's quantity stays editable — raising
        // it to N buys N fungible units, each serialised on its own at receiving.
        // A vehicle stays one unit (its quantity is locked in the table), since
        // each needs its own plate and VEH code, so two vehicles are two lines.
        line.quantity = "1";
      }

      return repriced(line);
    }));

  /**
   * Quantity moves the amount on EVERY kind of line.
   *
   * It used to be gated on `isGoodsLine`, so changing the quantity of an asset
   * or a vehicle line left the amount where it was — and gated on the catalogue
   * having a price, so a custom item never multiplied either. Both gates are
   * gone: the line's own rate is what multiplies, and every line has one.
   */
  const setLineQuantity = (key: string, quantity: string) =>
    setLines((ls) => ls.map((l) => (l.key === key ? repriced({ ...l, quantity }) : l)));

  /** Typing a rate re-derives the read-only amount from rate x quantity. */
  const setLineRate = (key: string, rate: string) =>
    setLines((ls) => ls.map((l) => (
      l.key === key ? { ...l, rate, amount: lineAmount(rate, l.quantity) } : l
    )));

  const addLine    = () => setLines((ls) => [...ls, emptyLine()]);
  const removeLine = (key: string) => setLines((ls) => (ls.length === 1 ? [emptyLine()] : ls.filter((l) => l.key !== key)));

  /** Open the full "new item" form, remembering which line asked for it. */
  const openAddFor = (key: string) => { setAddForKey(key); setAddOpen(true); };

  /**
   * A line for something that is not in the system yet.
   *
   * It fills the row the dropdown was opened from rather than appending a new
   * one. Appending was what the old header button did, and it left the typist
   * with the blank row they had been working in still sitting above the one
   * they had just filled — reading as a mistake they then had to tidy up.
   */
  const addDraft = (draft: NewItemDraft) => {
    const filled = (base: Line): Line => {
      // A new item's price is the price of ONE unit — it fills the Rate, and the
      // read-only Amount follows from rate x quantity. Writing it into Amount
      // instead (as this did) mislabelled a unit price as a line total the
      // moment the quantity was more than one.
      const rate = draft.unit_price > 0 ? String(draft.unit_price) : base.rate;
      // The GST asked for in the same dialog, on the same terms as the rate:
      // it fills the box only while the box is empty, so a rate corrected off
      // the bill is never overwritten. Without this the number was typed in the
      // dialog, saved onto the catalogue item, and then had to be typed AGAIN
      // into the line before the purchase carried any tax at all.
      const gst = !base.gst_rate && draft.gst_rate != null
        ? String(draft.gst_rate)
        : base.gst_rate;
      return {
        ...base,
        kind: draft.kind,
        label: draft.label,
        product_id: "",
        product_name: draft.kind === "stock" ? draft.product?.name ?? draft.label : draft.label,
        product: draft.product,
        machine: draft.machine,
        vehicle: draft.vehicle,
        uom: draft.uom || base.uom,
        rate,
        gst_rate: gst,
        amount: lineAmount(rate, base.quantity),
      };
    };

    setLines((ls) => {
      const target = addForKey;
      if (target && ls.some((l) => l.key === target)) {
        return ls.map((l) => (l.key === target ? filled(l) : l));
      }
      // No target — the dialog was opened some other way. Fall back to the old
      // behaviour, still avoiding a stranded blank first row.
      const line = filled(emptyLine());
      const blank = ls.length === 1 && !ls[0].product_id && !ls[0].label;
      return blank ? [line] : [...ls, line];
    });

    setAddForKey(null);
    toast.success(`${draft.label} added to this purchase`);
  };

  const totals = useMemo(() => {
    const taxable = lines.reduce((sum, l) => sum + num(l.amount), 0);
    const tax     = lines.reduce((sum, l) => sum + lineTax(l), 0);
    return { taxable, tax, total: taxable + tax };
  }, [lines]);

  const buildItems = () =>
    lines
      // A goods line only counts once it names something. A machine or vehicle
      // line always does — it IS the record.
      .filter((l) => !isGoodsLine(l.kind) || l.product_id || l.product_name.trim())
      .map((l) => {
        const base = {
          // A line still unset by the time it saves is stock — which is the
          // server's own default, so the two cannot disagree.
          item_kind: l.kind === "" ? "stock" : l.kind,
          quantity: Number(l.quantity),
          uom: l.uom.trim(),
          rate: num(l.rate),
          amount: num(l.amount),
          // The server splits this into CGST + SGST or IGST from the place of
          // supply and stores all three, so the GST returns keep reading what
          // they always have.
          gst_rate: l.gst_rate.trim() === "" ? null : num(l.gst_rate),
          notes: l.notes.trim(),
        };
        if (l.kind === "machine") {
          return { ...base, machine_id: l.machine_id ? Number(l.machine_id) : 0, machine: l.machine };
        }
        if (l.kind === "vehicle") {
          return { ...base, vehicle_id: l.vehicle_id ? Number(l.vehicle_id) : 0, vehicle: l.vehicle };
        }
        return {
          ...base,
          product_id: l.product_id ? Number(l.product_id) : 0,
          product_name: l.product_name.trim(),
          // Only present when Add New Item filled it in; the server ignores it
          // for an item that already exists.
          product: l.product,
        };
      });

  /** The terms as typed — the default text when nobody has touched them. */
  const termsText = terms ?? defaultTerms;

  const save = async (submitNow: boolean) => {
    // "Who is requesting this?" is gone with the field. The server stamps the
    // logged-in employee, which is the only honest answer anyway.
    if (!requestDate) { toast.error("The purchase needs a date"); return; }
    // An ORDER needs a vendor and a price on every line: a payment posts to the
    // vendor's ledger, and the PO is what the vendor is asked to supply against.
    // A REQUEST needs neither — the purchasing desk fills them in when confirming.
    if (asOrder && !vendorId) { toast.error("Choose a supplier for this order"); return; }

    const items = buildItems();
    if (items.length === 0) { toast.error("Add at least one item"); return; }
    if (items.some((i) => !(i.quantity > 0))) { toast.error("Every line needs a quantity greater than 0"); return; }
    if (asOrder && items.some((i) => !(i.rate > 0))) { toast.error("Every line on an order needs a rate"); return; }

    const payload: Record<string, unknown> = {
      request_date: requestDate,
      vendor: vendor.trim(),
      vendor_id: vendorId ? Number(vendorId) : 0,
      needed_by: neededBy,
      notes: notes.trim(),
      items,
    };
    if (asOrder) {
      // Blank = follow the default from Settings; only a real change is stored.
      payload.terms = termsText.trim() === defaultTerms.trim() ? "" : termsText.trim();
    }
    if (mode === "order-edit") payload.bill_no = billNo.trim();
    if (mode === "confirm" && reviewNote.trim()) payload.review_note = reviewNote.trim();

    setSaving(true);
    try {
      let savedId: number | string | undefined = id;
      let message = "Purchase request saved";

      if (mode === "order-new") {
        const res = await purchaseOrderApi.create(payload);
        savedId = res.data?.id;
        message = `Purchase order ${res.data?.po_number ?? ""} created`.replace("  ", " ");
      } else if (mode === "confirm") {
        const res = await purchaseOrderApi.confirm(id!, payload);
        message = `Confirmed as ${res.data?.po_number ?? "a purchase order"} — send it to the supplier next`;
      } else if (mode === "order-edit") {
        await purchaseOrderApi.update(id!, payload);
        message = "Purchase order updated";
      } else {
        const res = editing
          ? await purchaseRequestApi.update(id!, payload)
          : await purchaseRequestApi.create(payload);
        savedId = res.data?.id ?? id;
        message = editing ? "Purchase request updated" : submitNow ? "Purchase request submitted" : "Purchase request saved";

        // Submitting is a second call on purpose: the request has to exist before
        // it can be moved along, and a failure here still leaves the draft saved.
        if (submitNow && savedId) {
          try {
            await purchaseRequestApi.setStatus(savedId, "submitted");
            if (editing) message = "Purchase request submitted";
          } catch (err) {
            toast.error(
              "Saved as a draft, but could not submit it: "
              + (err instanceof Error ? err.message : "unknown error"),
            );
            navigate(`${base}/${savedId}`, { replace: true });
            return;
          }
        }
      }

      toast.success(message);
      setSavedSnapshot(snapshot);
      // A new item may have been created, so the catalogue and anything
      // counting stock have both moved.
      publishDataChange("purchases", "inventory", "stock", "products", "machines", "vehicles", "payables", "ledger");
      navigate(savedId ? `${base}/${savedId}` : base, { replace: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  /** The confirmer turning a request down, with the reason the requester will see. */
  const sendBack = async () => {
    if (!reviewNote.trim()) { toast.error("Say why it is being sent back"); return; }
    setSaving(true);
    try {
      await purchaseOrderApi.reject(id!, reviewNote.trim());
      toast.success("Sent back to the requester");
      setSavedSnapshot(snapshot);
      setSendBackOpen(false);
      publishDataChange("purchases");
      navigate("/inventory/purchases?queue=to_confirm", { replace: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not send it back");
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <PageLoadingSkeleton />;

  const close = () => navigate(editing && id ? `${base}/${id}` : base, { replace: true });
  const HEADING: Record<Mode, { title: string; subtitle: string }> = {
    "request-new":  { title: "New Purchase Request", subtitle: "What is needed and roughly what it costs. The purchasing desk picks the supplier and confirms it as an order." },
    "request-edit": { title: `Edit ${prNumber}`, subtitle: "Changes go to the purchasing desk when you submit." },
    "order-new":    { title: "New Purchase Order", subtitle: "An order placed directly, without a request. It gets its PO number as soon as it is saved." },
    "confirm":      { title: `Review ${prNumber}`, subtitle: `Raised by ${requestedBy || "—"}. Fix anything that needs fixing, then confirm it as a purchase order.` },
    "order-edit":   { title: `Edit ${poNumber || prNumber}`, subtitle: "Corrections to a confirmed order. Re-send it to the supplier if what they were sent has changed." },
  };
  const form = (
    <div className="space-y-6">
      <DetailPageHeader
        backFallback={editing && id ? `${base}/${id}` : base}
        title={HEADING[mode].title}
        subtitle={HEADING[mode].subtitle}
      />

      <AddInventoryItemDialog open={addOpen} onOpenChange={setAddOpen} onAdd={addDraft} />

      <SectionCard title="Purchase details">
        {/* "Requested by" was a dropdown of every employee that the person
            filling the form set to themselves — a question with one honest
            answer that the screen already knew. The server stamps it from the
            session now. */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <Label htmlFor="pr-date">Date</Label>
            <Input id="pr-date" type="date" value={requestDate} onChange={(e) => setRequestDate(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pr-needed">Needed by</Label>
            <Input id="pr-needed" type="date" value={neededBy} min={requestDate || undefined}
                   onChange={(e) => setNeededBy(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pr-vendor">
              {asOrder ? <>Supplier <span className="text-destructive">*</span></> : "Preferred supplier (optional)"}
            </Label>
            <VendorPicker
              id="pr-vendor"
              value={vendorId}
              onChange={(next) => { setVendorId(next.id); setVendor(next.name); }}
            />
          </div>
          {/* The supplier's bill number exists only once the vendor has billed,
              so it is never asked for on a new request or order. It is entered
              when the goods are received; here only to correct it afterwards. */}
          {mode === "order-edit" && (
            <div className="space-y-1.5">
              <Label htmlFor="pr-bill">Supplier bill / invoice number</Label>
              <Input id="pr-bill" placeholder="From the supplier's bill" value={billNo} onChange={(e) => setBillNo(e.target.value)} />
            </div>
          )}
        </div>
      </SectionCard>

      <SectionCard
        title="Line items"
        subtitle="Pick something already in the system, or add what is not."
        bodyPadding=""
        headerAction={
          /* "Add New Item" used to sit here. It is inside the Item dropdown on
             each line now: the moment you find the goods are missing is the
             moment you are looking for them in that box, and a button in the
             card header is somewhere else to go. */
          <Button type="button" size="sm" onClick={addLine}>
            <Plus className="h-3.5 w-3.5" /> Add line item
          </Button>
        }
      >
        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                {["Item", "Type", "Qty", "Unit", "Rate", "Amount", "GST %", "Tax", "Total", ""].map((h, i) => (
                  <th key={h || i}
                      className={cn(
                        "text-left py-3 px-3 text-xs font-medium uppercase tracking-wider text-muted-foreground",
                        i === 0 && "min-w-[240px]",
                      )}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => {
                // Undefined while the kind is unset — deliberately, so the Type
                // column can stay blank instead of asserting "Stock" about a row
                // that names nothing yet.
                const Meta = line.kind === "" ? null : KIND_META[line.kind];
                const Icon = Meta?.icon;
                return (
                  <tr key={line.key} className="border-b align-top">
                    <td className="py-2 px-3">
                      {/* ONE dropdown, every kind. Which picker a line got used
                          to depend on what the line already was, and a new line
                          is unset — so it always got the stock-only one, and the
                          assets and vehicles already on the books could not be
                          reached from this column at all. */}
                      <ItemCombobox
                        kind={line.kind}
                        productId={line.product_id}
                        unitId={line.kind === "machine" ? line.machine_id : line.vehicle_id}
                        name={line.label || line.product_name}
                        products={products}
                        machines={machines}
                        vehicles={vehicles}
                        onChange={(next) => setLineItem(line.key, next)}
                        onAddNew={() => openAddFor(line.key)}
                      />
                    </td>
                    <td className="py-2 px-3">
                      {/* Blank until the item says what this is. */}
                      {Meta ? (
                        // The icon moved here from the item cell, which now
                        // holds a dropdown for every kind — the badge is where
                        // the kind is stated, so it is where the icon belongs.
                        <Badge className={cn("border mt-2 gap-1", kindClass(line.kind as PurchaseItemKind))}>
                          {Icon && <Icon className="h-3 w-3 shrink-0" />}
                          {Meta.label}
                        </Badge>
                      ) : (
                        <span className="mt-2 block text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="py-2 px-3 w-24">
                      {/* Editable on stock and asset lines — the bill says "3
                          set-top boxes" or "5 UPS", and an asset line buys N
                          fungible units, each serialised one by one at receiving.
                          A vehicle is one registered unit, so its quantity is
                          locked to 1: two vans are two lines, each received and
                          registered on its own with its own VEH code. */}
                      <Input type="number" min="0.001" step="0.001" value={line.quantity}
                             disabled={line.kind === "vehicle"}
                             title={line.kind === "vehicle" ? "A vehicle is one unit — add a line for each" : undefined}
                             onChange={(e) => setLineQuantity(line.key, e.target.value)} />
                    </td>
                    <td className="py-2 px-3 w-32">
                      <UomCombobox value={line.uom} onChange={(v) => setLine(line.key, { uom: v })} />
                    </td>
                    <td className="py-2 px-3 w-32">
                      {/* Price of ONE unit. Amount below follows it. */}
                      <Input type="number" min="0" step="0.01" placeholder="0.00" value={line.rate}
                             onChange={(e) => setLineRate(line.key, e.target.value)} />
                    </td>
                    <td className="py-2 px-3 w-32">
                      {/* Rate x Qty, read-only. The amount is always the rate
                          times the quantity beside it, so there is nothing to
                          type here — change the Rate or the Qty and this follows. */}
                      <p className="flex h-10 items-center tabular-nums text-card-foreground">
                        {num(line.amount) > 0 ? inr(num(line.amount)) : "—"}
                      </p>
                    </td>
                    <td className="py-2 px-3 w-24">
                      {/* ONE rate off the bill. It used to be two boxes of
                          rupees, CGST and SGST, which meant reading 18% and
                          typing 9% worth of money into each. The split is
                          derived from the place of supply on save. */}
                      <Input type="number" min="0" max="100" step="0.01" placeholder="—"
                             value={line.gst_rate}
                             onChange={(e) => setLine(line.key, { gst_rate: e.target.value })} />
                    </td>
                    <td className="py-2 px-3 w-28">
                      <p className="flex h-10 items-center tabular-nums text-muted-foreground">
                        {line.gst_rate.trim() === "" ? "—" : inr(lineTax(line))}
                      </p>
                    </td>
                    <td className="py-2 px-3 w-32">
                      <p className="flex h-10 items-center font-medium tabular-nums text-card-foreground">
                        {inr(num(line.amount) + lineTax(line))}
                      </p>
                    </td>
                    <td className="py-2 px-3">
                      <Button type="button" variant="ghost" size="icon" className="mt-1"
                              aria-label="Remove line" onClick={() => removeLine(line.key)}>
                        <X className="h-4 w-4 text-destructive" />
                      </Button>
                    </td>
                  </tr>
                );
              })}
              <tr className="bg-muted/30">
                <td colSpan={4} className="py-3 px-3 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Taxable {inr(totals.taxable)} · Tax {inr(totals.tax)}
                </td>
                <td colSpan={3} className="py-3 px-3 text-right text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Estimated total
                </td>
                <td className="py-3 px-3 font-bold tabular-nums text-card-foreground">{inr(totals.total)}</td>
                <td />
              </tr>
            </tbody>
          </table>
        </ScrollableX>
      </SectionCard>

      <SectionCard title="Notes">
        <Textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)}
                  placeholder={asOrder ? "Internal notes about this order" : "Anything the purchasing desk needs to know"} />
      </SectionCard>

      {asOrder && (
        <SectionCard
          title="Terms & conditions"
          subtitle="Printed on the purchase order. Starts from the default in Settings — change it here for this order only."
          headerAction={terms !== null && termsText.trim() !== defaultTerms.trim() ? (
            <Button type="button" size="sm" variant="outline" onClick={() => setTerms(null)}>
              <Undo2 className="h-3.5 w-3.5" /> Use default
            </Button>
          ) : undefined}
        >
          <Textarea rows={5} value={termsText} onChange={(e) => setTerms(e.target.value)} maxLength={4000}
                    placeholder="No default terms are set in Settings yet — type this order's terms here." />
        </SectionCard>
      )}

      {mode === "confirm" && (
        <SectionCard title="Remark for the requester" subtitle="Optional. Shown on the order, e.g. why a quantity or supplier was changed.">
          <Textarea rows={2} value={reviewNote} onChange={(e) => setReviewNote(e.target.value)} maxLength={500} />
        </SectionCard>
      )}

      <div className="flex flex-wrap items-center justify-start gap-2">
        <Button variant="outline" disabled={saving} onClick={() => confirmDiscard(close)}>Cancel</Button>
        {mode === "confirm" ? (
          <>
            <Button variant="outline" disabled={saving} onClick={() => setSendBackOpen(true)}>
              <Undo2 className="h-4 w-4" /> Send back
            </Button>
            <Button disabled={saving} onClick={() => void save(false)}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <ClipboardCheck className="h-4 w-4" />}
              Confirm as purchase order
            </Button>
          </>
        ) : asOrder ? (
          <Button disabled={saving} onClick={() => void save(false)}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {mode === "order-new" ? "Create purchase order" : "Save changes"}
          </Button>
        ) : (
          <>
            <Button variant="outline" disabled={saving} onClick={() => void save(false)}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {editing ? "Save changes" : "Save as draft"}
            </Button>
            {/* Only a draft moves to submitted; a sent-back request is reopened first. */}
            {(!editing || status === "draft") && (
              <Button disabled={saving} onClick={() => void save(true)}>
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                Save and submit
              </Button>
            )}
          </>
        )}
      </div>

      <FormDialogWrapper
        open={sendBackOpen}
        onOpenChange={(v) => { if (!saving) setSendBackOpen(v); }}
        title={`Send ${prNumber} back?`}
        saving={saving}
        submitLabel="Send back"
        onSubmit={(e) => { e.preventDefault(); void sendBack(); }}
      >
        <p className="text-sm text-muted-foreground">
          It goes back to {requestedBy || "the requester"} to fix and resubmit. Changes made on this screen are not saved.
        </p>
        <Textarea rows={3} value={reviewNote} onChange={(e) => setReviewNote(e.target.value)} maxLength={500}
                  placeholder="Why — e.g. wrong item, quantity too high, already in stock" />
      </FormDialogWrapper>
    </div>
  );

  // Create and edit are both pages — see PatrolForm for why.
  return form;
}
