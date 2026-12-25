import { apiFetch } from "@/lib/api/client";

/** Per-tenant company profile used on generated documents (invoices/quotations). */
export type CompanyProfile = {
  name: string; subtitle: string; gstin: string;
  logo: string;
  primaryColor: string;
  email: string; phone: string; address: string;
  bankName: string; bankAccount: string; bankIfsc: string; bankBranch: string;
  /** Default per-cent used by a tax invoice when a line names no rate. */
  gstRate: number;
  /** The business's own state code — decides CGST+SGST against IGST. Migration 160. */
  placeOfSupply: string;
  /** Default terms printed on sales and purchase documents (migration 207). Each document may override its own. */
  salesTerms: string;
  purchaseTerms: string;
};

const FALLBACK: CompanyProfile = {
  name: "Your Company", subtitle: "", logo: "", primaryColor: "#2e3192", gstin: "", email: "", phone: "", address: "",
  bankName: "", bankAccount: "", bankIfsc: "", bankBranch: "",
  gstRate: 18, placeOfSupply: "33", salesTerms: "", purchaseTerms: "",
};

let cache: CompanyProfile | null = null;

type Env = { success: boolean; data: any };

/** Fetch & cache the current tenant's company profile (call once after login). */
export async function loadCompanyProfile(): Promise<CompanyProfile> {
  try {
    const r = await apiFetch<Env>("/admin/me/company");
    const d = r.data ?? {};
    cache = {
      name: d.company_name || "Your Company",
      subtitle: d.company_subtitle || "",
      logo: d.company_logo || "",
      primaryColor: d.company_primary_color || "#2e3192",
      gstin: d.gstin || "",
      email: d.company_email || "",
      phone: d.company_phone || "",
      address: d.company_address || "",
      bankName: d.company_bank_name || "",
      bankAccount: d.company_bank_account || "",
      bankIfsc: d.company_bank_ifsc || "",
      bankBranch: d.company_bank_branch || "",
      gstRate: Number(d.gst_rate ?? 18) || 18,
      // The GSTIN's first two digits are the state and outrank the setting;
      // the setting only answers for a tenant that has not filled one in.
      placeOfSupply: String(d.gstin || "").slice(0, 2) || String(d.mptv_place_of_supply || "33"),
      salesTerms: d.mptv_sales_terms || "",
      purchaseTerms: d.mptv_purchase_terms || "",
    };
  } catch {
    cache = cache ?? FALLBACK;
  }
  return cache;
}

/** Cached profile (FALLBACK until loaded). Safe to call from sync PDF code. */
export function getCompanyProfile(): CompanyProfile {
  return cache ?? FALLBACK;
}
