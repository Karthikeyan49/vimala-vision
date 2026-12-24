/**
 * GST place of supply and the CGST / SGST / IGST split — mirrors `backend/helpers/Gst.php`.
 *
 * Within the business's own state the tax is CGST + SGST, half each; to another state it is IGST.
 * A party's state is its `state_code`, else the first two digits of its GSTIN, else the business's
 * own state (a walk-in buyer at the counter).
 */

export const GST_STATES: Record<string, string> = {
  "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand",
  "06": "Haryana", "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim",
  "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya",
  "18": "Assam", "19": "West Bengal", "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh",
  "24": "Gujarat", "26": "Dadra and Nagar Haveli and Daman and Diu", "27": "Maharashtra", "29": "Karnataka", "30": "Goa",
  "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry", "35": "Andaman and Nicobar Islands",
  "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh", "97": "Other Territory",
};

/** For a state picker: [{ value: "33", label: "33 · Tamil Nadu" }, …]. */
export const GST_STATE_OPTIONS = Object.entries(GST_STATES).map(([value, name]) => ({ value, label: `${value} · ${name}` }));

/** Above this value a consignment needs an e-way bill (Rule 138). */
export const EWAY_BILL_THRESHOLD = 50000;

export function stateName(code: string | null | undefined): string {
  return (code && GST_STATES[code]) || "";
}

/** "33-Tamil Nadu", as GSTR-1 writes a place of supply. */
export function stateLabel(code: string | null | undefined): string {
  return code && GST_STATES[code] ? `${code}-${GST_STATES[code]}` : "";
}

/** The party's state: its state code, else its GSTIN's; null when neither is known. */
export function stateOf(stateCode: string | null | undefined, gstin: string | null | undefined): string | null {
  if (stateCode && GST_STATES[stateCode]) return stateCode;
  const g = (gstin ?? "").trim();
  return g.length >= 2 && GST_STATES[g.slice(0, 2)] ? g.slice(0, 2) : null;
}

export function placeOfSupply(stateCode: string | null | undefined, gstin: string | null | undefined, businessState: string): string {
  return stateOf(stateCode, gstin) ?? businessState;
}

export interface GstSplit { cgst: number; sgst: number; igst: number; intra: boolean }

/** Intra-state halves go to CGST and SGST (an odd paisa to SGST, so the parts add up); else IGST. */
export function splitTax(tax: number, placeOfSupplyCode: string, businessState: string): GstSplit {
  const t = Math.round(tax * 100) / 100;
  if (placeOfSupplyCode !== businessState) return { cgst: 0, sgst: 0, igst: t, intra: false };
  const cgst = Math.floor((t * 100) / 2) / 100;
  return { cgst, sgst: Math.round((t - cgst) * 100) / 100, igst: 0, intra: true };
}

const GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export function gstinCheckDigit(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const value = GSTIN_CHARS.indexOf(first14[i] ?? "");
    if (value < 0) return "";
    const product = value * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36];
}

/** Format, state and check digit of a GSTIN. */
export function isValidGstin(gstin: string): boolean {
  const g = gstin.trim().toUpperCase();
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) return false;
  if (!GST_STATES[g.slice(0, 2)]) return false;
  return g[14] === gstinCheckDigit(g.slice(0, 14));
}

export const isValidPan = (pan: string) => /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan.trim().toUpperCase());
export const isValidIfsc = (ifsc: string) => /^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc.trim().toUpperCase());
