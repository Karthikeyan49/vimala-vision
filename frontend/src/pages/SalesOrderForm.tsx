import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Loader2, Plus, Send, Undo2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { RecordCombobox, type ComboOption } from "@/components/RecordCombobox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { DetailPageHeader } from "@/components/DetailPageHeader";
import { SectionCard } from "@/components/SectionCard";
import { PageLoadingSkeleton } from "@/components/PageLoadingSkeleton";
import { customerApi } from "@/lib/api/mptv/customers";
import { machineApi } from "@/lib/api/mptv/machines";
import { operatorApi } from "@/lib/api/mptv/operators";
import { productApi } from "@/lib/api/mptv/products";
import { saleApi } from "@/lib/api/mptv/sales";
import { operatorOption } from "@/lib/operatorOption";
import { publishDataChange } from "@/lib/dataRefresh";
import { inr } from "@/lib/mptv";
import { getCompanyProfile, loadCompanyProfile } from "@/lib/companyProfile";
import { cn } from "@/lib/utils";
import type { Customer } from "@/types/mptv/customers";
import type { Machine } from "@/types/mptv/machines";
import type { Operator } from "@/types/mptv/operators";
import type { Product } from "@/types/mptv/products";
import type { SalePayload } from "@/types/mptv/sales";

/** One customer as a RecordCombobox option — name, with the code beside it. */
function customerOption(c: Customer): ComboOption {
  return {
    value: String(c.id),
    label: c.name,
    // The office code — it is what somebody has in front of them and what
    // they will type to find this customer. The system id stands in only for
    // a customer nobody has coded yet.
    hint: (c.code?.trim() || c.customer_code?.trim()) || undefined,
    meta: [c.area, c.phone].filter(Boolean).join(" · ") || undefined,
  };
}
import { useUnsavedChanges, useDiscardConfirm } from "@/components/UnsavedChangesGuard";

/**
 * New Sales Order — a page, not a dialog, built to the same shape as the New
 * Purchase Request page.
 *
 * A sale is a header (who it is going to, when) plus a line table, exactly like
 * a purchase. It used to be a full-screen dialog whose body scrolled inside the
 * page, which pushed the running total out of sight the moment a fourth line
 * was added — the same reason the purchase request became a page.
 *
 * The order is created as a DRAFT ("Sales Order"). Confirming it — which moves
 * the stock — and recording payments both happen on the order's detail page,
 * the way approving and paying a purchase happen on the purchase's.
 *
 * Two kinds of line, as on a sale:
 *   • a serialised UNIT (an ONT or a set-top box) — one numbered thing, so its
 *     quantity is always 1;
 *   • a STOCK item (cable, connectors) — measured, so it takes a quantity, and
 *     cannot exceed what is on the shelf.
 */

type LineKind = "" | "unit" | "product";

type Line = {
  /** Stable across re-orders — the index is not, and React would reuse inputs. */
  key: string;
  kind: LineKind;
  unit_id: string;
  product_id: string;
  label: string;
  /** The unit's serial number — shown in its own column. Empty for a stock line. */
  serial_no: string;
  /** Unit of measure. A stock line takes the product's; a unit line is one number. */
  uom: string;
  /** Always "1" for a unit; editable for a stock line. */
  quantity: string;
  /** Price of ONE unit. */
  unit_price: string;
  /** GST frozen on this order line. */
  gst_rate: string;
  /** How many are on the shelf, for the stock-line guard. */
  on_hand: number;
};

let keySeed = 0;
const newKey = () => `sl-${++keySeed}`;
const emptyLine = (): Line => ({
  key: newKey(), kind: "", unit_id: "", product_id: "", label: "",
  serial_no: "", uom: "", quantity: "1", unit_price: "", gst_rate: "", on_hand: 0,
});

const num = (v: string) => Number(v) || 0;

/** A unit is one thing; a stock item is a quantity at a price. */
const lineAmount = (l: Line) =>
  l.kind === "product" ? num(l.quantity) * num(l.unit_price) : num(l.unit_price);

export default function SalesOrderForm() {
  const navigate = useNavigate();
  const { id } = useParams();
  const editingId = id ? Number(id) : null;

  // A sale goes to one party — an operator or a customer (migration 174).
  const [partyType, setPartyType]   = useState<"operator" | "customer">("operator");
  const [operatorId, setOperatorId] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [soldOn, setSoldOn]         = useState(() => new Date().toISOString().slice(0, 10));
  const [notes, setNotes]           = useState("");
  /*
   * This order's terms (migration 207). null = follow the default in Settings;
   * the box shows that default so it can be edited in place, and saving text
   * that still matches it stores nothing, so the order keeps following it.
   */
  const [terms, setTerms]           = useState<string | null>(null);
  const [defaultTerms, setDefaultTerms] = useState(() => getCompanyProfile().salesTerms);
  const [discount, setDiscount]     = useState("");
  const [billNumber, setBillNumber] = useState("");
  const [existingStatus, setExistingStatus] = useState<"draft" | "confirmed" | null>(null);
  const [lines, setLines]           = useState<Line[]>([emptyLine()]);

  const [operators, setOperators]   = useState<Operator[]>([]);
  const [customers, setCustomers]   = useState<Customer[]>([]);
  const [available, setAvailable]   = useState<Machine[]>([]);
  const [items, setItems]           = useState<Product[]>([]);
  const [saving, setSaving]         = useState(false);
  const [loading, setLoading]       = useState(!!editingId);

  useEffect(() => {
    loadCompanyProfile().then((p) => setDefaultTerms(p.salesTerms)).catch(() => undefined);
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(!!editingId);
    Promise.all([
      operatorApi.list({ status: "active", per_page: "all" }),
      customerApi.list({ status: "active", per_page: "all" }),
      // Only free shelf units are offered for a new line. A unit already on this
      // order is added back as this line's current option below.
      machineApi.list({ inventory_class: "stock", status: "in_stock", sellable: "1", per_page: "all" }),
      productApi.list({ is_active: "1", per_page: "all" }),
      editingId ? saleApi.get(editingId) : Promise.resolve(null),
    ]).then(([operatorRes, customerRes, machineRes, productRes, saleRes]) => {
      if (!active) return;
      const productRows = productRes.data ?? [];
      setOperators(operatorRes.data ?? []);
      setCustomers(customerRes.data ?? []);
      setAvailable(machineRes.data ?? []);
      setItems(productRows);

      if (saleRes) {
        const sale = saleRes.data;
        if (sale.status !== "draft" && sale.status !== "confirmed") {
          toast.error("This order can no longer be edited because an invoice has already been raised.");
          navigate(`/sales/${sale.id}`, { replace: true });
          return;
        }
        setPartyType(sale.party_type ?? "operator");
        setOperatorId(sale.operator_id ? String(sale.operator_id) : "");
        setCustomerId(sale.customer_id ? String(sale.customer_id) : "");
        setSoldOn(sale.sold_on);
        setNotes(sale.notes ?? "");
        setTerms(sale.terms ?? null);
        setDiscount(sale.discount_amount ? String(sale.discount_amount) : "");
        setBillNumber(sale.bill_number ?? "");
        setExistingStatus(sale.status);
        setLines(sale.items.map((item) => {
          const product = item.product_id ? productRows.find((p) => p.id === item.product_id) : undefined;
          return {
            key: newKey(),
            kind: item.unit_id ? "unit" : "product",
            unit_id: item.unit_id ? String(item.unit_id) : "",
            product_id: item.product_id ? String(item.product_id) : "",
            label: item.product_name
              ?? [item.machine_id, item.item_type || item.model].filter(Boolean).join(" · ")
              ?? "Item",
            serial_no: item.serial_no ?? "",
            uom: item.unit ?? (item.unit_id ? "nos" : product?.unit ?? ""),
            quantity: String(item.quantity),
            unit_price: String(item.unit_price),
            gst_rate: item.gst_rate == null ? "" : String(item.gst_rate),
            on_hand: (product?.on_hand ?? product?.stock_qty ?? 0)
              + (sale.status === "confirmed" && !item.unit_id ? item.quantity : 0),
          } satisfies Line;
        }));
        // Re-capture after React applies the loaded values; otherwise the blank
        // create form becomes the edit form's dirty baseline.
        setSavedSnapshot(null);
      }
    }).catch((err) => {
      if (!active) return;
      toast.error(err instanceof Error ? err.message : "Could not load the sales order form");
      if (editingId) navigate(`/sales/${editingId}`, { replace: true });
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [editingId, navigate]);

  // Unsaved-changes guard, same as the purchase form.
  const snapshot = JSON.stringify({ partyType, operatorId, customerId, soldOn, notes, terms, discount, lines });
  const termsText = terms ?? defaultTerms;
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(null);
  useEffect(() => { if (savedSnapshot === null) setSavedSnapshot(snapshot); }, [snapshot, savedSnapshot]);
  const dirty = !loading && !saving && savedSnapshot !== null && snapshot !== savedSnapshot;
  useUnsavedChanges(dirty, "sales-order-form");
  const confirmDiscard = useDiscardConfirm();

  const setLine = (key: string, patch: Partial<Line>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const addLine    = () => setLines((ls) => [...ls, emptyLine()]);
  const removeLine = (key: string) => setLines((ls) => (ls.length === 1 ? [emptyLine()] : ls.filter((l) => l.key !== key)));

  /** Units already on another line — a serial cannot be sold twice on one order. */
  const chosenUnits = useMemo(
    () => new Set(lines.filter((l) => l.kind === "unit").map((l) => l.unit_id)),
    [lines],
  );

  /** The picker for one line: available units + stock, grouped, this line's own pick kept. */
  const optionsFor = (line: Line): ComboOption[] => {
    const units = available
      .filter((m) => !chosenUnits.has(String(m.id)) || String(m.id) === line.unit_id)
      .map<ComboOption>((m) => ({
        value: `unit:${m.id}`,
        label: `${m.machine_id} · ${m.item_type || m.model || "unit"}`,
        hint: m.serial_no ? `SN ${m.serial_no}` : undefined,
        meta: m.mac_address || undefined,
        group: "Units — one each",
      }));
    if (line.kind === "unit" && line.unit_id && !units.some((option) => option.value === `unit:${line.unit_id}`)) {
      units.unshift({
        value: `unit:${line.unit_id}`,
        label: line.label,
        hint: line.serial_no ? `SN ${line.serial_no}` : undefined,
        meta: existingStatus === "confirmed" ? "Currently on this confirmed order" : "Currently on this order",
        group: "Units — one each",
      });
    }
    // Only NON-serialised stock is sold by quantity (cable, connectors). A
    // serialised item — a Box, an ONT — is sold by picking its numbered units,
    // which are the "Units — one each" group above; its `stock_qty` is always 0
    // (its stock lives in `machines`), so listing it here only showed a
    // misleading "0 on hand" beside the very units on offer right above it.
    const stock = items
      .filter((p) => !p.is_serialised)
      .map<ComboOption>((p) => ({
        value: `product:${p.id}`,
        label: p.name,
        hint: p.sku || undefined,
        meta: `${p.on_hand ?? p.stock_qty} ${p.unit} on hand`,
        group: "Stock — by quantity",
      }));
    return [...units, ...stock];
  };

  const pickItem = (key: string, value: string) => {
    const [kind, rawId] = value.split(":");
    if (kind === "unit") {
      const m = available.find((x) => String(x.id) === rawId);
      if (!m) return;
      setLine(key, {
        kind: "unit", unit_id: rawId, product_id: "",
        label: `${m.machine_id} · ${m.item_type || m.model || "unit"}${m.serial_no ? ` · SN ${m.serial_no}` : ""}`,
        serial_no: m.serial_no ?? "",
        // A serialised unit is one number off the shelf; its UoM comes from the
        // unit and falls back to "nos" so the column is never blank.
        uom: m.unit || "nos", quantity: "1",
        unit_price: m.unit_price ? String(m.unit_price) : "",
        gst_rate: m.gst_rate == null ? "" : String(m.gst_rate),
        on_hand: 0,
      });
    } else if (kind === "product") {
      const p = items.find((x) => String(x.id) === rawId);
      if (!p) return;
      setLine(key, {
        kind: "product", product_id: rawId, unit_id: "",
        label: `${p.name}${p.sku ? ` · ${p.sku}` : ""}`,
        // Counted stock is not serial-tracked — the serial column stays blank.
        serial_no: "",
        uom: p.unit, quantity: "1",
        unit_price: p.unit_price ? String(p.unit_price) : "",
        gst_rate: p.gst_rate == null ? "" : String(p.gst_rate),
        on_hand: p.on_hand ?? p.stock_qty,
      });
    }
  };

  const filled = lines.filter((l) => l.kind !== "");
  const gross  = Math.round(filled.reduce((s, l) => s + lineAmount(l), 0) * 100) / 100;
  const discountAmount = num(discount);
  const total  = Math.round(Math.max(0, gross - discountAmount) * 100) / 100;
  const grossGst = filled.reduce((sum, line) => {
    const rate = num(line.gst_rate);
    const amount = lineAmount(line);
    return sum + (rate > 0 ? amount - amount / (1 + rate / 100) : 0);
  }, 0);
  const gstIncluded = Math.round((gross > 0 ? grossGst * total / gross : 0) * 100) / 100;

  const save = async (confirmNow: boolean) => {
    if (partyType === "operator" && !operatorId) { toast.error("Which operator is this going to?"); return; }
    if (partyType === "customer" && !customerId) { toast.error("Which customer is this going to?"); return; }
    if (!soldOn)     { toast.error("The order needs a date"); return; }
    if (filled.length === 0) { toast.error("Add at least one unit or stock item"); return; }
    if (!Number.isFinite(discountAmount) || discountAmount < 0) { toast.error("Discount cannot be negative"); return; }
    if (discountAmount - gross > 0.005) { toast.error("Discount cannot be more than the gross order value"); return; }

    for (const [i, l] of filled.entries()) {
      const price = Number(l.unit_price);
      if (!Number.isFinite(price) || price < 0) { toast.error(`Line ${i + 1} needs a price`); return; }
      const gst = Number(l.gst_rate);
      if (l.gst_rate && (!Number.isFinite(gst) || gst < 0 || gst > 100)) {
        toast.error(`Line ${i + 1} GST must be between 0 and 100`); return;
      }
      if (l.kind === "product") {
        const q = Number(l.quantity);
        if (!Number.isFinite(q) || q <= 0) { toast.error(`Line ${i + 1} needs a quantity above zero`); return; }
        if (q > l.on_hand) { toast.error(`Only ${l.on_hand} ${l.uom} of ${l.label} on hand`); return; }
      }
    }

    const payload: SalePayload = {
      party_type: partyType,
      ...(partyType === "operator"
        ? { operator_id: Number(operatorId) }
        : { customer_id: Number(customerId) }),
      sold_on: soldOn,
      // A draft owes the whole amount until it is confirmed and paid; the server
      // derives the real mode from what is left owing, so this cannot disagree.
      payment_mode: "credit",
      discount_amount: discountAmount,
      notes: notes.trim(),
      terms: termsText.trim() === defaultTerms.trim() ? "" : termsText.trim(),
      items: filled.map((l) => l.kind === "unit"
        ? { unit_id: Number(l.unit_id), unit_price: num(l.unit_price), gst_rate: l.gst_rate === "" ? null : num(l.gst_rate) }
        : { product_id: Number(l.product_id), quantity: num(l.quantity), unit_price: num(l.unit_price), gst_rate: l.gst_rate === "" ? null : num(l.gst_rate) }),
      // Nothing collected here — payments are recorded on the order's page after
      // it is confirmed, exactly as a purchase is paid from its own page.
      payments: [],
    };

    setSaving(true);
    try {
      const res = editingId ? await saleApi.update(editingId, payload) : await saleApi.create(payload);
      const savedId = res.data?.id;

      // Confirming is a second call on purpose: the order has to exist before it
      // can be moved along, and a failure here still leaves the draft saved.
      if (!editingId && confirmNow && savedId) {
        try {
          await saleApi.confirm(savedId);
        } catch (err) {
          toast.error("Saved as a draft, but could not confirm it: "
            + (err instanceof Error ? err.message : "unknown error"));
          setSavedSnapshot(snapshot);
          publishDataChange("sales", "operator-dues", "stock", "inventory", "machines");
          navigate(`/sales/${savedId}`);
          return;
        }
      }

      toast.success(editingId
        ? "Sales order updated"
        : (confirmNow ? "Sales order confirmed — stock moved" : "Sales order saved as a draft"));
      setSavedSnapshot(snapshot);
      publishDataChange("sales", "operator-dues", "stock", "inventory", "machines");
      navigate(savedId ? `/sales/${savedId}` : "/sales");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Could not ${editingId ? "update" : "create"} the sales order`);
    } finally {
      setSaving(false);
    }
  };

  const close = () => navigate(editingId ? `/sales/${editingId}` : "/sales");

  if (loading) return <PageLoadingSkeleton />;

  return (
    <div className="space-y-6">
      <DetailPageHeader
        backFallback="/sales"
        title={editingId ? "Edit Sales Order" : "New Sales Order"}
        subtitle={editingId
          ? "Correct the order before its invoice is raised. Confirmed inventory and dues are reconciled when you save."
          : "Who it is going to and what they are getting. Confirm it on its page to move the stock; invoice it when you bill."}
      />

      <SectionCard title="Sale details">
        <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
          <div className="space-y-1.5">
            <Label>Sold to</Label>
            <Select value={partyType} disabled={existingStatus === "confirmed"} onValueChange={(v) => setPartyType(v as "operator" | "customer")}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="operator">Operator</SelectItem>
                <SelectItem value="customer">Customer</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5 md:col-span-2">
            <Label htmlFor="so-party">{partyType === "operator" ? "Operator" : "Customer"}</Label>
            {partyType === "operator" ? (
              <RecordCombobox
                id="so-party"
                value={operatorId}
                onChange={setOperatorId}
                disabled={existingStatus === "confirmed"}
                options={operators.map(operatorOption)}
                placeholder="Search by name or TCCL ID…"
                searchPlaceholder="Name or TCCL ID…"
              />
            ) : (
              <RecordCombobox
                id="so-party"
                value={customerId}
                onChange={setCustomerId}
                disabled={existingStatus === "confirmed"}
                options={customers.map(customerOption)}
                placeholder="Search by name or code…"
                searchPlaceholder="Name or code…"
              />
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="so-date">Date</Label>
            <Input id="so-date" type="date" value={soldOn} onChange={(e) => setSoldOn(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="so-bill">Bill number</Label>
            <Input id="so-bill" value={billNumber || "Assigned on save"} readOnly className="bg-muted/40" />
          </div>
        </div>
      </SectionCard>

      <SectionCard
        title="Line items"
        subtitle="A numbered unit off the shelf, or stock by the quantity."
        bodyPadding=""
        headerAction={
          <Button type="button" size="sm" onClick={addLine}>
            <Plus className="h-3.5 w-3.5" /> Add line item
          </Button>
        }
      >
        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                {["Item", "Serial No", "Qty", "Unit", "Rate", "GST %", "GST included", "Amount", ""].map((h, i) => (
                  <th key={h || i}
                      className={cn(
                        "text-left py-3 px-3 text-xs font-medium uppercase tracking-wider text-muted-foreground",
                        i === 0 && "min-w-[260px]",
                      )}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => {
                const selected = line.kind === "unit" ? `unit:${line.unit_id}`
                  : line.kind === "product" ? `product:${line.product_id}` : "";
                return (
                  <tr key={line.key} className="border-b align-top">
                    <td className="py-2 px-3">
                      <RecordCombobox
                        value={selected}
                        onChange={(v) => pickItem(line.key, v)}
                        options={optionsFor(line)}
                        placeholder="Pick a unit or stock item…"
                        searchPlaceholder="Serial, MAC, name or SKU…"
                      />
                    </td>
                    {/* The unit's serial, in its own column. A counted-stock line
                        has none, so it reads as a dash. */}
                    <td className="py-2 px-3">
                      <p className="flex h-10 items-center tabular-nums text-muted-foreground">
                        {line.serial_no || "—"}
                      </p>
                    </td>
                    <td className="py-2 px-3 w-24">
                      {/* A serialised unit is one thing; only a stock line takes a quantity. */}
                      {line.kind === "product" ? (
                        <Input type="number" min="0.001" step="0.001" value={line.quantity}
                               onChange={(e) => setLine(line.key, { quantity: e.target.value })} />
                      ) : (
                        <p className="flex h-10 items-center tabular-nums text-muted-foreground">{line.kind === "unit" ? "1" : "—"}</p>
                      )}
                    </td>
                    <td className="py-2 px-3 w-24">
                      <p className="flex h-10 items-center text-muted-foreground">{line.uom || "—"}</p>
                    </td>
                    <td className="py-2 px-3 w-32">
                      <Input type="number" min="0" step="0.01" placeholder="0.00" value={line.unit_price}
                             disabled={line.kind === ""}
                             onChange={(e) => setLine(line.key, { unit_price: e.target.value })} />
                    </td>
                    <td className="py-2 px-3 w-24">
                      <Input type="number" min="0" max="100" step="0.01" placeholder="—" value={line.gst_rate}
                             disabled={line.kind === ""}
                             onChange={(e) => setLine(line.key, { gst_rate: e.target.value })} />
                    </td>
                    <td className="py-2 px-3 w-32">
                      <p className="flex h-10 items-center tabular-nums text-muted-foreground">
                        {line.kind === "" ? "—" : inr(num(line.gst_rate) > 0
                          ? lineAmount(line) - lineAmount(line) / (1 + num(line.gst_rate) / 100)
                          : 0)}
                      </p>
                    </td>
                    <td className="py-2 px-3 w-32">
                      <p className="flex h-10 items-center font-medium tabular-nums text-card-foreground">
                        {line.kind === "" ? "—" : inr(lineAmount(line))}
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
              <tr className="border-t bg-muted/20">
                <td colSpan={7} className="py-2 px-3 text-right text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Gross value
                </td>
                <td className="py-2 px-3 font-medium tabular-nums text-card-foreground">{inr(gross)}</td>
                <td />
              </tr>
              <tr className="bg-muted/20">
                <td colSpan={7} className="py-2 px-3 text-right text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Discount
                </td>
                <td className="py-2 px-3">
                  <Input aria-label="Order discount" type="number" min="0" max={gross} step="0.01"
                         className="ml-auto w-32 text-right" value={discount}
                         onChange={(e) => setDiscount(e.target.value)} placeholder="0.00" />
                </td>
                <td />
              </tr>
              <tr className="bg-muted/20">
                <td colSpan={7} className="py-2 px-3 text-right text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  GST included after discount
                </td>
                <td className="py-2 px-3 tabular-nums text-muted-foreground">{inr(gstIncluded)}</td>
                <td />
              </tr>
              <tr className="bg-muted/30">
                <td colSpan={7} className="py-3 px-3 text-right text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Net order total
                </td>
                <td className="py-3 px-3 font-bold tabular-nums text-card-foreground">{inr(total)}</td>
                <td />
              </tr>
            </tbody>
          </table>
        </ScrollableX>
      </SectionCard>

      <SectionCard title="Notes">
        <Textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)}
                  placeholder="Anything worth noting about this order" />
      </SectionCard>

      <SectionCard
        title="Terms & conditions"
        subtitle="Printed on this order's invoice. Starts from the default in Settings — change it here for this order only."
        headerAction={terms !== null && termsText.trim() !== defaultTerms.trim() ? (
          <Button type="button" size="sm" variant="outline" onClick={() => setTerms(null)}>
            <Undo2 className="h-3.5 w-3.5" /> Use default
          </Button>
        ) : undefined}
      >
        <Textarea rows={4} value={termsText} onChange={(e) => setTerms(e.target.value)} maxLength={4000}
                  placeholder="No default sales terms are set in Settings yet — type this order's terms here." />
      </SectionCard>

      <div className="flex flex-wrap items-center justify-start gap-2">
        <Button variant="outline" disabled={saving} onClick={() => confirmDiscard(close)}>Cancel</Button>
        {editingId ? (
          <Button disabled={saving} onClick={() => void save(false)}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Save changes
          </Button>
        ) : (
          <>
            <Button variant="outline" disabled={saving} onClick={() => void save(false)}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Save as draft
            </Button>
            <Button disabled={saving} onClick={() => void save(true)}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              Save &amp; confirm
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
