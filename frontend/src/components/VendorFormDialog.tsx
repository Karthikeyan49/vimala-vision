import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { PhoneField } from "@/components/PhoneField";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { FormDialogWrapper } from "@/components/FormDialogWrapper";
import { FormDivider, FormGrid, FormRow } from "@/components/FormGrid";
import { vendorApi } from "@/lib/api/mptv/vendors";
import {
  VENDOR_EMPTY, vendorFormError, vendorPayload, vendorToForm,
  type VendorFormValues,
} from "@/lib/vendorForm";
import type { Vendor } from "@/types/mptv/vendors";
import { EmailField } from "@/components/EmailField";

/**
 * A vendor, in a dialog.
 *
 * Deliberately a popup rather than a page, and used in two places for two
 * reasons:
 *
 *   - **Adding one from inside a purchase.** A bill arrives from a supplier
 *     nobody has bought from before, and sending the store keeper away to a
 *     Vendors page loses the half-typed bill. A nested create must never
 *     navigate away from the form it was started in.
 *   - **Editing one from the Vendors list**, where the record is small enough
 *     that a page would be more travel than the edit is worth.
 *
 * Nothing is staged: the vendor is created on the server when this saves, so
 * the picker that opened it can select a real id immediately. That is the right
 * trade here — a vendor is a master record worth keeping even if the purchase
 * it was created for is abandoned.
 */

export function VendorFormDialog({ open, onOpenChange, vendor, initialName, onSaved, pageMode = false }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Editing an existing vendor; omit to add one. */
  vendor?: Vendor | null;
  /** Seeds the name when opened from a picker somebody had already typed into. */
  initialName?: string;
  onSaved: (vendor: Vendor) => void;
  /** The Vendors master uses a full create route; purchase quick-add stays a dialog. */
  pageMode?: boolean;
}) {
  const [form, setForm]     = useState<VendorFormValues>(VENDOR_EMPTY);
  const [saving, setSaving] = useState(false);

  // Re-seeded on `open` as well, which is what stops one vendor's values
  // leaking into the next "Add a vendor" click.
  useEffect(() => {
    if (!open) return;
    setForm(vendor ? vendorToForm(vendor) : { ...VENDOR_EMPTY, name: initialName?.trim() ?? "" });
  }, [open, vendor, initialName]);

  const set = <K extends keyof VendorFormValues>(k: K, v: VendorFormValues[K]) =>
    setForm((f) => ({ ...f, [k]: v }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const problem = vendorFormError(form);
    if (problem) { toast.error(problem); return; }

    setSaving(true);
    try {
      const payload = vendorPayload(form);

      const res = vendor
        ? await vendorApi.update(vendor.id, payload)
        : await vendorApi.create(payload);

      toast.success(vendor ? "Supplier updated" : `${payload.name} added to the supplier list`);
      onOpenChange(false);
      if (res.data) onSaved(res.data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the vendor");
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialogWrapper
      open={open}
      onOpenChange={onOpenChange}
      title={vendor ? `Edit ${vendor.name}` : "Add a vendor"}
      saving={saving}
      onSubmit={submit}
      submitLabel={vendor ? "Save Changes" : "Add supplier"}
      contentClassName={pageMode ? "h-[100dvh] max-h-none max-w-none overflow-y-auto rounded-none border-0" : "max-w-2xl"}
    >
      <VendorFields form={form} set={set} />
    </FormDialogWrapper>
  );
}

export default VendorFormDialog;

/**
 * Every vendor field, once.
 *
 * The dialog and the page render this same body, so a field added here appears
 * in both — which is the whole reason the quick-add popup and the master form
 * can stay in step while staying two different shapes.
 */
export function VendorFields({ form, set }: {
  form: VendorFormValues;
  set: <K extends keyof VendorFormValues>(k: K, v: VendorFormValues[K]) => void;
}) {
  return (
      <FormGrid>
        <FormRow label="Supplier name" required htmlFor="ven-name">
          <Input id="ven-name" value={form.name} onChange={(e) => set("name", e.target.value)}
                 placeholder="e.g. Sun Cables" />
        </FormRow>
        <FormRow label="Contact person" htmlFor="ven-contact">
          <Input id="ven-contact" value={form.contact_person}
                 onChange={(e) => set("contact_person", e.target.value)} />
        </FormRow>
        <FormRow label="Phone" htmlFor="ven-phone">
          <PhoneField id="ven-phone" value={form.phone} onChange={(v) => set("phone", v)} />
        </FormRow>
        <FormRow label="Email" htmlFor="ven-email">
          <EmailField id="ven-email" value={form.email} onChange={(v) => set("email", v)} />
        </FormRow>
        <FormRow
          label="GSTIN"
          htmlFor="ven-gstin"
          hint="Leave blank for a supplier who is not registered."
        >
          <Input id="ven-gstin" value={form.gstin} placeholder="33ABCDE1234F1Z5"
                 className="uppercase sm:w-64"
                 onChange={(e) => set("gstin", e.target.value)} />
        </FormRow>
  
        <FormDivider label="Address" />
  
        <FormRow label="Address" htmlFor="ven-address">
          <Textarea id="ven-address" rows={2} value={form.address}
                    onChange={(e) => set("address", e.target.value)}
                    placeholder="Door no., street, landmark" />
        </FormRow>
        <FormRow label="City" htmlFor="ven-city">
          <Input id="ven-city" value={form.city} onChange={(e) => set("city", e.target.value)} />
        </FormRow>
        <FormRow label="District" htmlFor="ven-district">
          <Input id="ven-district" value={form.district} onChange={(e) => set("district", e.target.value)} />
        </FormRow>
        <FormRow label="State" htmlFor="ven-state">
          <Input id="ven-state" value={form.state} onChange={(e) => set("state", e.target.value)} />
        </FormRow>
        <FormRow label="Pincode" htmlFor="ven-pincode">
          <Input id="ven-pincode" className="sm:w-40" value={form.pincode}
                 onChange={(e) => set("pincode", e.target.value)} />
        </FormRow>
  
        <FormDivider label="Terms" />
  
        <FormRow label="Payment terms" htmlFor="ven-terms" hint="Free text — “30 days”, “on delivery”.">
          <Input id="ven-terms" value={form.payment_terms}
                 onChange={(e) => set("payment_terms", e.target.value)} />
        </FormRow>
        <FormRow label="Status">
          <Select value={form.status} onValueChange={(v) => set("status", v as Vendor["status"])}>
            <SelectTrigger className="sm:w-48"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="active">Active</SelectItem>
              <SelectItem value="inactive">Inactive</SelectItem>
            </SelectContent>
          </Select>
        </FormRow>
        <FormRow label="Notes" htmlFor="ven-notes">
          <Textarea id="ven-notes" rows={2} value={form.notes}
                    onChange={(e) => set("notes", e.target.value)} />
        </FormRow>
      </FormGrid>
  );
}
