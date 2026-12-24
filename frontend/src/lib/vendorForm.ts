import { PHONE_ERROR, isValidPhone } from "@/lib/phone";
import type { Vendor } from "@/types/mptv/vendors";

/**
 * The vendor form's shape, shared by the page and the quick-add dialog.
 *
 * These live apart from the components deliberately: a module that exports both
 * components and plain functions breaks Vite's fast refresh, and — more to the
 * point — this is the contract the two forms agree on. Keeping it in one place
 * is what stops them drifting over what a blank credit limit means or whether
 * GSTIN is upper-cased before it is stored.
 */
export const VENDOR_EMPTY = {
  name: "",
  contact_person: "",
  phone: "",
  email: "",
  gstin: "",
  address: "",
  city: "",
  district: "",
  state: "Tamil Nadu",
  pincode: "",
  payment_terms: "",
  status: "active" as Vendor["status"],
  notes: "",
};

export type VendorFormValues = typeof VENDOR_EMPTY;

export function vendorToForm(vendor: Vendor): VendorFormValues {
  return {
    name: vendor.name ?? "",
    contact_person: vendor.contact_person ?? "",
    phone: vendor.phone ?? "",
    email: vendor.email ?? "",
    gstin: vendor.gstin ?? "",
    address: vendor.address ?? "",
    city: vendor.city ?? "",
    district: vendor.district ?? "",
    state: vendor.state ?? "Tamil Nadu",
    pincode: vendor.pincode ?? "",
    payment_terms: vendor.payment_terms ?? "",
    status: vendor.status ?? "active",
    notes: vendor.notes ?? "",
  };
}

/**
 * The form's values as the API wants them.
 *
 * Shared with the page form so the two can never disagree about what a blank
 * credit limit means, or whether GSTIN is upper-cased before it is stored.
 */
export function vendorPayload(form: VendorFormValues) {
  return {
    name: form.name.trim(),
    contact_person: form.contact_person.trim(),
    phone: form.phone.trim(),
    email: form.email.trim(),
    gstin: form.gstin.trim().toUpperCase(),
    address: form.address.trim(),
    city: form.city.trim(),
    district: form.district.trim(),
    state: form.state.trim(),
    pincode: form.pincode.trim(),
    payment_terms: form.payment_terms.trim(),
    status: form.status,
    notes: form.notes.trim(),
  };
}

/** Shared validation, so the page and the dialog reject the same things. */
export function vendorFormError(form: VendorFormValues): string | null {
  if (!form.name.trim()) return "Supplier name is required";
  // Optional here — but if one is typed it has to be a number that dials.
  if (form.phone && !isValidPhone(form.phone)) return PHONE_ERROR;
  return null;
}
