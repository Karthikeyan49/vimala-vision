import { useEffect, useMemo, useState } from "react";
import { Boxes, Loader2, PackagePlus } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";

import { FormPage } from "@/components/FormPage";
import { FormSection } from "@/components/FormSection";
import { SerialUploadButton } from "@/components/SerialUploadButton";
import {
  markFormSaved,
  useDiscardConfirm,
  useUnsavedChanges,
} from "@/components/UnsavedChangesGuard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/SearchSelect";
import { machineApi } from "@/lib/api/mptv/machines";
import { productApi } from "@/lib/api/mptv/products";
import { publishDataChange } from "@/lib/dataRefresh";
import type { Product } from "@/types/mptv/products";

const FORM_ID = "manual-stock-form";
/**
 * The most one manual addition takes — the same caps the API enforces.
 *
 * A serial-tracked item becomes one unit (and one serial number) each, so a
 * batch is bounded by what a sheet of serials carries. Measured stock — cable
 * in metres, connectors — is one counter going up, so the limit there only
 * catches a mistyped extra zero. A single 500 for both is what stopped a
 * 1,000 m drum of cable being added at all.
 */
const MAX_SERIALISED_UNITS = 5000;
const MAX_MEASURED_QUANTITY = 10_000_000;

/**
 * Manual stock receipt.
 *
 * Adding Stock is deliberately different from adding an Item. The item is the
 * catalogue definition (name, price, tax); this page selects that existing
 * item and adds physical quantity to it without pretending a purchase exists.
 */
export default function StockFormPage() {
  const navigate = useNavigate();
  const confirmDiscard = useDiscardConfirm();
  const [products, setProducts] = useState<Product[]>([]);
  const [productId, setProductId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [serialText, setSerialText] = useState("");
  const [notes, setNotes] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  useUnsavedChanges(dirty, FORM_ID);

  useEffect(() => {
    let cancelled = false;
    productApi.list({ is_active: "1", per_page: "all" })
      .then((response) => {
        if (!cancelled) setProducts(response.data ?? []);
      })
      .catch((error) => {
        if (!cancelled) toast.error(error instanceof Error ? error.message : "Could not load stock items");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, []);

  const selected = useMemo(
    () => products.find((product) => String(product.id) === productId) ?? null,
    [productId, products],
  );

  const serials = useMemo(
    () => serialText.split(/\r?\n/).map((serial) => serial.trim()).filter(Boolean),
    [serialText],
  );
  const quantityNumber = Number(quantity);
  const maxQuantity = selected?.is_serialised ? MAX_SERIALISED_UNITS : MAX_MEASURED_QUANTITY;
  const currentStock = selected
    ? selected.is_serialised
      ? selected.serialised_in_stock ?? 0
      : selected.on_hand ?? selected.stock_qty
    : 0;

  const leave = () => navigate("/inventory/stock", { replace: true });

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selected) {
      toast.error("Choose the stock item to add");
      return;
    }
    if (!Number.isInteger(quantityNumber) || quantityNumber < 1 || quantityNumber > maxQuantity) {
      toast.error(
        selected.is_serialised
          ? `A serial-tracked item takes 1 to ${maxQuantity.toLocaleString("en-IN")} units at a time — add the rest as another batch`
          : `Quantity must be a whole number between 1 and ${maxQuantity.toLocaleString("en-IN")}`,
      );
      return;
    }
    if (selected.is_serialised && serials.length !== quantityNumber) {
      toast.error(`Enter exactly ${quantityNumber} serial number${quantityNumber === 1 ? "" : "s"}`);
      return;
    }

    setSaving(true);
    try {
      await machineApi.addManualStock({
        product_id: selected.id,
        quantity: quantityNumber,
        ...(selected.is_serialised ? { serial_numbers: serials } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      });
      toast.success(`${quantityNumber} ${selected.name} added to stock`);
      publishDataChange("stock", "machines", "products", "inventory");
      markFormSaved(FORM_ID);
      setDirty(false);
      leave();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not add stock");
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormPage
      title="Add Stock"
      description="Add received quantity manually to an existing Stock item. No purchase record is created."
      backLabel="Stock"
      onBack={() => confirmDiscard(leave)}
      headerIcon={(
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary" aria-hidden>
          <PackagePlus className="h-6 w-6" />
        </span>
      )}
    >
      {loading ? (
        <div className="space-y-4" aria-label="Loading stock items">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-6">
          <FormSection
            icon={Boxes}
            title="Stock quantity"
            description="Choose what arrived and record how many units are entering the store."
            tone="slate"
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <Label>Stock item <span className="text-destructive">*</span></Label>
                <Select
                  value={productId}
                  onValueChange={(value) => {
                    setProductId(value);
                    setSerialText("");
                    setDirty(true);
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder={products.length ? "Choose an existing Stock item" : "No Stock items available"} />
                  </SelectTrigger>
                  <SelectContent className="max-h-72">
                    {products.map((product) => (
                      <SelectItem key={product.id} value={String(product.id)}>
                        {product.sku} · {product.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  Create names, prices and GST on the Items page; use this page only to add quantity.
                </p>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="stock-quantity">Quantity to add <span className="text-destructive">*</span></Label>
                <Input
                  id="stock-quantity"
                  type="number"
                  min={1}
                  max={maxQuantity}
                  step={1}
                  value={quantity}
                  onChange={(event) => { setQuantity(event.target.value); setDirty(true); }}
                />
              </div>

              <div className="space-y-1.5">
                <Label>Currently in stock</Label>
                <div className="flex h-9 items-center rounded-md border bg-muted/30 px-3 text-sm tabular-nums">
                  {selected ? `${currentStock.toLocaleString("en-IN")} ${selected.unit || "units"}` : "—"}
                </div>
              </div>
            </div>

            {selected?.is_serialised && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="stock-serials">Serial numbers <span className="text-destructive">*</span></Label>
                  <span className={serials.length === quantityNumber ? "text-xs text-primary" : "text-xs text-muted-foreground"}>
                    {serials.length} of {Number.isInteger(quantityNumber) && quantityNumber > 0 ? quantityNumber : 0}
                  </span>
                </div>
                {/* 100 boxes → upload the sheet of 100 serials instead of typing
                    them. It fills the box below, where they can still be checked. */}
                <SerialUploadButton
                  max={MAX_SERIALISED_UNITS}
                  maxLabel="can be added at once"
                  disabled={saving}
                  onLoaded={(rows, file) => {
                    setSerialText(rows.map((r) => r.serial_no).join("\n"));
                    setDirty(true);
                    const n = rows.length;
                    if (Number.isInteger(quantityNumber) && quantityNumber === n) {
                      toast.success(`${n} serial number${n === 1 ? "" : "s"} loaded from ${file}`);
                    } else {
                      // The quantity is what the desk said arrived; the file
                      // disagreeing is worth a look before it is overruled.
                      toast.warning(`${file} has ${n} serial number${n === 1 ? "" : "s"}, but the quantity is ${quantity || 0}`, {
                        action: { label: `Set quantity to ${n}`, onClick: () => setQuantity(String(n)) },
                      });
                    }
                  }}
                />
                <Textarea
                  id="stock-serials"
                  rows={Math.min(10, Math.max(3, Number.isInteger(quantityNumber) ? quantityNumber : 3))}
                  placeholder="Enter one serial number per line"
                  value={serialText}
                  autoCapitalize="off"
                  spellCheck={false}
                  onChange={(event) => { setSerialText(event.target.value); setDirty(true); }}
                />
                {serials.length > 0 && serials.length !== quantityNumber && serials.length <= MAX_SERIALISED_UNITS && (
                  <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs"
                          onClick={() => { setQuantity(String(serials.length)); setDirty(true); }}>
                    Set quantity to {serials.length} to match the serial numbers
                  </Button>
                )}
                <p className="text-xs text-muted-foreground">
                  Type one per line or upload an Excel sheet. Serial numbers are saved as entered. A separate Stock ID is generated automatically for every unit.
                </p>
              </div>
            )}
          </FormSection>

          <div className="space-y-1.5">
            <Label htmlFor="stock-notes">Notes</Label>
            <Textarea
              id="stock-notes"
              rows={3}
              placeholder="Optional reason or delivery reference"
              value={notes}
              onChange={(event) => { setNotes(event.target.value); setDirty(true); }}
            />
          </div>

          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" disabled={saving} onClick={() => confirmDiscard(leave)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || products.length === 0}>
              {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Adding…</> : "Add Stock"}
            </Button>
          </div>
        </form>
      )}
    </FormPage>
  );
}
