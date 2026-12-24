import { useEffect, useState } from "react";
import { api } from "@/lib/api/admin";

/** What a printed document needs from Settings → Business Profile (GET /business-profile). */
export interface PrintProfile {
  print_name: string;
  legal_name: string;
  trade_name: string;
  address: string;
  phone: string;
  email: string;
  website: string;
  gstin: string;
  pan: string;
  state_label: string;
  authorised_signatory: string;
  print_invoice_copies: number;
  print_paper: "A4" | "A5";
  logo: string | null;
}

/** GST copy labels: Rule 48(4) for invoices, Rule 55(2) for delivery challans. */
export const INVOICE_COPY_LABELS = ["Original for recipient", "Duplicate for transporter", "Triplicate for supplier"] as const;
export const CHALLAN_COPY_LABELS = ["Original for consignee", "Duplicate for transporter", "Triplicate for consignor"] as const;

let profilePromise: Promise<PrintProfile | null> | null = null;

/** Drop the cached profile, so the next print shows a changed logo or address (call after saving it). */
export function forgetBusinessProfile(): void {
  profilePromise = null;
}

/** The business profile, logo included, fetched once per page and shared by every print on it. Null while loading or when it cannot be read. */
export function useBusinessProfile(): PrintProfile | null {
  const [profile, setProfile] = useState<PrintProfile | null>(null);
  useEffect(() => {
    profilePromise ??= api.get<PrintProfile>("/business-profile").then((r) => r.data ?? null).catch(() => {
      profilePromise = null; // try again on the next print
      return null;
    });
    let live = true;
    void profilePromise.then((p) => { if (live) setProfile(p); });
    return () => { live = false; };
  }, []);
  return profile;
}
