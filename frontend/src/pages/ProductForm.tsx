import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { IndianRupee, List, Loader2, Package, Receipt, Save, ToggleLeft } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { CreatableCombobox } from "@/components/ui/creatable-combobox";
import { FormPage } from "@/components/FormPage";
import { FormSection } from "@/components/FormSection";
import { markFormSaved, useUnsavedChanges, useDiscardConfirm } from "@/components/UnsavedChangesGuard";
import { productsApi } from "@/lib/api/products";
import { DROPDOWN_KEYS } from "@/lib/api/mptv/dropdowns";

/**
 * Sales item create / edit — a full page, both times.
 *
 * These fields were a two-column grid inside a dialog, which meant the GST
 * pair and the serialisation switch — the two that change what happens
 * downstream — sat below the fold of a popup nobody scrolled. Grouped on a
 * page, each group says what it is for before its fields.
 */

const EMPTY = {
  name: "",
  sku: "",
  category: "",
  description: "",
  unit: "Piece",
  unit_price: 0,
  stock_qty: 0,
  is_serialised: false,
  is_active: true,
  // Migration 160 — what a tax invoice needs when this item is sold. The rate
  // is a string so "not set" (blank) stays distinct from a genuine 0 %: blank
  // falls back to the tenant default, 0 prints as nil-rated.
  hsn_code: "",
  gst_rate: "",
};

/**
 * Units the business actually buys in. Free text let the same thing be entered as
 * "Piece", "piece", "pcs" and "Nos", which then read as four different units on
 * a purchase request.
 */
const UNITS = ["Piece", "Metre", "Box", "Roll", "Set", "Pair"];

export default function ProductForm() {
  const { id } = useParams();
  const navigate = useNavigate();
  const isEdit = !!id;
  const confirmDiscard = useDiscardConfirm();

  const [form, setForm]       = useState(EMPTY);
  const [loading, setLoading] = useState(isEdit);
  const [saving, setSaving]   = useState(false);
  const [dirty, setDirty]     = useState(false);
  const [sku, setSku]         = useState("");

  useUnsavedChanges(dirty, "product-form");

  useEffect(() => {
    if (!id) { setForm(EMPTY); setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    productsApi.get(Number(id))
      .then((res) => {
        const p = res.data;
        if (cancelled || !p) return;
        setSku(p.sku);
        setForm({
          name: p.name,
          sku: p.sku,
          category: p.category ?? "",
          description: p.description ?? "",
          unit: p.unit,
          unit_price: p.unit_price,
          is_serialised: p.is_serialised ?? false,
          stock_qty: p.stock_qty,
          is_active: p.is_active,
          hsn_code: p.hsn_code ?? "",
          gst_rate: p.gst_rate != null ? String(p.gst_rate) : "",
        });
        // Loading the record is not the user typing in it.
        setDirty(false);
      })
      .catch((err) => {
        if (!cancelled) toast.error(err instanceof Error ? err.message : "Could not load this sales item");
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [id]);

  const set = (k: string, v: unknown) => {
    setDirty(true);
    setForm((f) => ({ ...f, [k]: v }));
  };

  const leave = () => navigate(isEdit && id ? `/products/${id}` : "/products", { replace: true });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim())   { toast.error("Name is required"); return; }
    if (!form.sku.trim())    { toast.error("SKU is required"); return; }
    if (form.unit_price < 0) { toast.error("Unit price must be 0 or greater"); return; }
    if (form.hsn_code.trim() && !/^\d{4,8}$/.test(form.hsn_code.trim())) {
      toast.error("An HSN code is 4 to 8 digits");
      return;
    }
    if (form.gst_rate !== "") {
      const rate = Number(form.gst_rate);
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
        toast.error("GST rate must be between 0 and 100");
        return;
      }
    }
    // Blank is sent as null, not as 0: the server reads null as "nobody has
    // set a rate" and falls back to the tenant default at print time.
    const payload = {
      ...form,
      hsn_code: form.hsn_code.trim(),
      gst_rate: form.gst_rate === "" ? null : Number(form.gst_rate),
    };

    setSaving(true);
    try {
      const res = isEdit && id
        ? await productsApi.update(Number(id), payload)
        : await productsApi.create(payload);
      toast.success(isEdit ? "Sales item updated" : "Sales item created");
      // markFormSaved before setDirty, not instead of it: the state update is
      // async, so at the instant navigate() runs the guard would still read
      // this form as dirty and block the very navigation the save asked for.
      markFormSaved("product-form");
      setDirty(false);
      const newId = res.data?.id;
      navigate(isEdit && id ? `/products/${id}` : (newId ? `/products/${newId}` : "/products"), { replace: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormPage
      title={isEdit ? `Edit ${sku || "Sales Item"}` : "New Sales Item"}
      description={
        isEdit
          ? "Changes apply everywhere this item appears, including quotes and invoices already raised."
          : "Add an item we sell. Fields marked with * are required."
      }
      backLabel={isEdit ? "Sales item" : "Sales Items"}
      onBack={() => confirmDiscard(leave)}
      headerIcon={
        <span
          className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"
          aria-hidden="true"
        >
          <Package className="h-6 w-6" />
        </span>
      }
      actions={
        <Button type="button" variant="outline" onClick={() => confirmDiscard(() => navigate("/products", { replace: true }))}>
          <List className="h-4 w-4" /> View Sales Items
        </Button>
      }
    >
      {loading ? (
        <div className="space-y-5" aria-label="Loading sales item">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="grid gap-4 sm:grid-cols-2">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ))}
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-6">
          <FormSection
            icon={Package}
            title="Basic Information"
            description="What the item is called and how it is identified."
            tone="blue"
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="prod-name">Name *</Label>
                <Input id="prod-name" value={form.name} onChange={(e) => set("name", e.target.value)}
                       placeholder="Set-top box" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="prod-sku">SKU *</Label>
                <Input id="prod-sku" value={form.sku} onChange={(e) => set("sku", e.target.value)}
                       placeholder="e.g. STB-001" />
              </div>
              <div className="space-y-1.5">
                {/* §7.1 — the business Set-top Box, Modem, Cable, and Custom Add. Anything
                    the user types is saved and offered again next time. */}
                <Label>Item Type</Label>
                <CreatableCombobox
                  optionsKey={DROPDOWN_KEYS.salesItem}
                  value={form.category}
                  onChange={(v) => set("category", v)}
                  placeholder="Set-top Box, Modem, Cable…"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="prod-unit">Unit</Label>
                <Select value={form.unit} onValueChange={(v) => set("unit", v)}>
                  <SelectTrigger id="prod-unit"><SelectValue placeholder="Piece / Metre / Box" /></SelectTrigger>
                  <SelectContent>
                    {UNITS.map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="prod-desc">Description</Label>
                <Textarea id="prod-desc" value={form.description} rows={2}
                          onChange={(e) => set("description", e.target.value)}
                          placeholder="Optional description" />
              </div>
            </div>
          </FormSection>

          <FormSection
            icon={IndianRupee}
            title="Price and Stock"
            description="What it sells for, and how much of it is on hand."
            tone="green"
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="prod-price">Unit Price (₹) *</Label>
                <Input id="prod-price" type="number" min="0" step="0.01" value={form.unit_price}
                       onChange={(e) => set("unit_price", parseFloat(e.target.value) || 0)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="prod-stock">Stock Qty</Label>
                <Input id="prod-stock" type="number" min="0" value={form.stock_qty}
                       onChange={(e) => set("stock_qty", parseInt(e.target.value) || 0)} />
              </div>
            </div>

            {/* Decides where a purchase of this item lands when it is received
                (§6.8): serialised items become units in Machines with a Make
                and Serial No each, everything else just moves Stock Qty. */}
            <div className="space-y-1.5 rounded-lg border p-3">
              <div className="flex items-center gap-3">
                <Switch checked={form.is_serialised} onCheckedChange={(v) => set("is_serialised", v)} id="prod_is_serialised" />
                <Label htmlFor="prod_is_serialised">Tracked by serial number</Label>
              </div>
              <p className="text-xs text-muted-foreground">
                {form.is_serialised
                  ? "Receiving a purchase asks for a Make and Serial No per unit, and each becomes a unit in stock."
                  : "Receiving a purchase just adds to Stock Qty. Turn this on for set-top boxes and modems."}
              </p>
            </div>
          </FormSection>

          {/* Only a tax invoice reads these, which is why they are last and
              neither is required — a counter bill prints without them. */}
          <FormSection
            icon={Receipt}
            title="Tax Details"
            description="Read only when a tax invoice is printed. Both optional."
            tone="violet"
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="prod_hsn">HSN code</Label>
                {/* No maxLength: the attribute truncates the RAW text before
                    the strip below runs, so typing one stray character silently
                    eats a digit off the end. Slice after stripping instead. */}
                <Input id="prod_hsn" value={form.hsn_code}
                       inputMode="numeric" placeholder="85444999"
                       onChange={(e) => set("hsn_code", e.target.value.replace(/\D/g, "").slice(0, 8))} />
                <p className="text-xs text-muted-foreground">Printed on the tax invoice.</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="prod_gst">GST rate (%)</Label>
                <Input id="prod_gst" type="number" min={0} max={100} step="0.01"
                       value={form.gst_rate} placeholder="Tenant default"
                       onChange={(e) => set("gst_rate", e.target.value)} />
                <p className="text-xs text-muted-foreground">
                  Leave blank to use the default from Settings. Zero means genuinely nil-rated.
                </p>
              </div>
            </div>
          </FormSection>

          <FormSection
            icon={ToggleLeft}
            title="Status"
            description="Inactive items stop being offered on new quotes and sales."
            tone="amber"
          >
            <div className="flex items-center gap-3">
              <Switch checked={form.is_active} onCheckedChange={(v) => set("is_active", v)} id="prod_is_active" />
              <Label htmlFor="prod_is_active">Active</Label>
            </div>
          </FormSection>

          <div className="flex items-center justify-start gap-2 pt-4">
            <Button type="button" variant="outline" onClick={() => confirmDiscard(leave)} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving
                ? <><Loader2 className="h-4 w-4 animate-spin mr-1" /> Saving…</>
                : <><Save className="h-4 w-4" /> {isEdit ? "Save Changes" : "Save Sales Item"}</>}
            </Button>
          </div>
        </form>
      )}
    </FormPage>
  );
}
