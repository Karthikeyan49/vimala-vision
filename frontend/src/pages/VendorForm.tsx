import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Factory, List, Loader2, Save } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { FormPage } from "@/components/FormPage";
import { markFormSaved, useUnsavedChanges, useDiscardConfirm } from "@/components/UnsavedChangesGuard";
import { VendorFields } from "@/components/VendorFormDialog";
import {
  VENDOR_EMPTY, vendorFormError, vendorPayload, vendorToForm,
  type VendorFormValues,
} from "@/lib/vendorForm";
import { vendorApi } from "@/lib/api/mptv/vendors";
import { publishDataChange } from "@/lib/dataRefresh";

/**
 * Vendor create / edit — a full page, both times.
 *
 * ## Why this exists alongside the dialog
 *
 * There are two genuinely different ways a vendor gets created, and they want
 * different shapes.
 *
 * Maintaining the vendor master — from the Vendors list, or from a vendor's own
 * record — is a task with its own address. It should be linkable, reloadable,
 * and reachable with Back, exactly like every other record form in the app.
 * That is this page.
 *
 * Adding one *from inside a purchase* is not that. A bill arrives from a
 * supplier nobody has bought from before, and navigating the store keeper away
 * to a Vendors page would lose the half-typed bill. That case keeps the dialog
 * in `VendorFormDialog`, and it is the same rule that keeps "record a payment"
 * and "return a machine" as popups: a side action started inside another form
 * must never navigate away from it.
 *
 * Both render `VendorFields`, so the two can never drift apart.
 */
export default function VendorForm() {
  const { id } = useParams();
  const navigate = useNavigate();
  const isEdit = !!id;
  const confirmDiscard = useDiscardConfirm();

  const [form, setForm]       = useState<VendorFormValues>(VENDOR_EMPTY);
  const [loading, setLoading] = useState(isEdit);
  const [saving, setSaving]   = useState(false);
  const [dirty, setDirty]     = useState(false);
  const [name, setName]       = useState("");

  useUnsavedChanges(dirty, "vendor-form");

  useEffect(() => {
    if (!id) { setForm(VENDOR_EMPTY); setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    vendorApi.get(id)
      .then((res) => {
        const vendor = res.data;
        if (cancelled || !vendor) return;
        setName(vendor.name ?? "");
        setForm(vendorToForm(vendor));
        // Loading the record is not the user typing in it.
        setDirty(false);
      })
      .catch((err) => {
        if (!cancelled) toast.error(err instanceof Error ? err.message : "Could not load this vendor");
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [id]);

  const set = <K extends keyof VendorFormValues>(k: K, v: VendorFormValues[K]) => {
    setDirty(true);
    setForm((f) => ({ ...f, [k]: v }));
  };

  const leave = () => navigate(isEdit && id ? `/vendors/${id}` : "/vendors", { replace: true });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const problem = vendorFormError(form);
    if (problem) { toast.error(problem); return; }

    setSaving(true);
    try {
      const payload = vendorPayload(form);
      const res = isEdit && id
        ? await vendorApi.update(id, payload)
        : await vendorApi.create(payload);
      toast.success(isEdit ? "Supplier updated" : `${payload.name} added to the supplier list`);
      // The purchase pickers read this list too.
      publishDataChange("vendors", "purchase_requests");
      // markFormSaved before setDirty, not instead of it: the state update is
      // async, so at the instant navigate() runs the guard would still read
      // this form as dirty and block the very navigation the save asked for.
      markFormSaved("vendor-form");
      setDirty(false);
      const newId = res.data?.id;
      navigate(isEdit && id ? `/vendors/${id}` : (newId ? `/vendors/${newId}` : "/vendors"), { replace: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the vendor");
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormPage
      title={isEdit ? `Edit ${name || "Supplier"}` : "New supplier"}
      description={
        isEdit
          ? "Changes apply everywhere this supplier appears, including purchases already raised."
          : "Add a supplier so purchase lines can be raised against them."
      }
      backLabel={isEdit ? "Supplier" : "Suppliers"}
      onBack={() => confirmDiscard(leave)}
      headerIcon={
        <span
          className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"
          aria-hidden="true"
        >
          <Factory className="h-6 w-6" />
        </span>
      }
      actions={
        <Button type="button" variant="outline" onClick={() => confirmDiscard(() => navigate("/vendors", { replace: true }))}>
          <List className="h-4 w-4" /> View Vendors
        </Button>
      }
    >
      {loading ? (
        <div className="space-y-5" aria-label="Loading supplier">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="grid gap-4 sm:grid-cols-2">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ))}
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-6">
          <VendorFields form={form} set={set} />

          <div className="flex items-center justify-start gap-2 pt-4">
            <Button type="button" variant="outline" disabled={saving} onClick={() => confirmDiscard(leave)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving
                ? <><Loader2 className="h-4 w-4 animate-spin mr-1" /> Saving…</>
                : <><Save className="h-4 w-4" /> {isEdit ? "Save Changes" : "Save supplier"}</>}
            </Button>
          </div>
        </form>
      )}
    </FormPage>
  );
}
