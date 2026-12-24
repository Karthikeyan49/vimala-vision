import { CheckCircle2, AlertTriangle } from "lucide-react";
import { ChoiceChips, CodeInput, FieldGroup, PercentInput } from "@/components/forms";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { GST_STATE_OPTIONS, GST_STATES, isValidGstin, isValidIfsc, isValidPan } from "@/lib/gst";

/** The KYC columns of a party (database/013_erp_foundation.sql); strings while a form is being filled in. */
export interface PartyKyc {
  gstin?: string | null;
  gst_registration?: string | null;
  state_code?: string | null;
  pan?: string | null;
  msme_type?: string | null;
  msme_no?: string | null;
  bank_name?: string | null;
  bank_account?: string | null;
  bank_ifsc?: string | null;
  tds_section?: string | null;
  tds_rate?: string | number | null;
  shipping_address?: string | null;
  notes?: string | null;
}

export const KYC_KEYS: (keyof PartyKyc)[] = ["gstin", "gst_registration", "state_code", "pan", "msme_type", "msme_no", "bank_name", "bank_account", "bank_ifsc", "tds_section", "tds_rate", "shipping_address", "notes"];

const REGISTRATIONS = [
  { value: "regular", label: "Regular" }, { value: "composition", label: "Composition" }, { value: "unregistered", label: "Unregistered" },
  { value: "sez", label: "SEZ" }, { value: "overseas", label: "Overseas" },
];
const MSME = [{ value: "", label: "Not MSME" }, { value: "micro", label: "Micro" }, { value: "small", label: "Small" }, { value: "medium", label: "Medium" }];
const TDS = [
  { value: "", label: "No TDS" }, { value: "194C", label: "194C - job work / contractor" }, { value: "194Q", label: "194Q - purchase of goods" },
  { value: "194J", label: "194J - professional fees" }, { value: "194H", label: "194H - commission" }, { value: "194I", label: "194I - rent" },
];

/** Strip a form value to what the API takes: empty text becomes null so a cleared field is cleared. */
export function kycPayload(v: PartyKyc): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of KYC_KEYS) {
    const x = v[k];
    out[k] = x === undefined || x === "" ? null : x;
  }
  if (out.gstin) out.gstin = String(out.gstin).toUpperCase();
  return out;
}

/** GSTIN, checked as it is typed. A full number also fills the state, the PAN and "Regular". */
export function GstinField({ value, onChange, error }: { value: PartyKyc; onChange: (patch: PartyKyc) => void; error?: string }) {
  const gstin = (value.gstin ?? "").toUpperCase();
  const registered = ["regular", "composition", "sez"].includes(value.gst_registration ?? "");
  const gstinState: "none" | "partial" | "ok" | "bad" = !gstin ? "none" : gstin.length < 15 ? "partial" : isValidGstin(gstin) ? "ok" : "bad";

  const setGstin = (raw: string) => {
    const g = raw.toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 15);
    const patch: PartyKyc = { gstin: g };
    if (g.length >= 2 && GST_STATES[g.slice(0, 2)]) patch.state_code = g.slice(0, 2);
    if (g.length === 15) patch.pan = g.slice(2, 12);
    if (g.length > 0 && ["unregistered", "consumer", "", null, undefined].includes(value.gst_registration as string)) patch.gst_registration = "regular";
    onChange(patch);
  };

  return (
    <Field label="GSTIN" error={error}
      hint={gstinState === "ok" ? <span className="inline-flex items-center gap-1 text-success"><CheckCircle2 className="h-3.5 w-3.5" /> Valid GSTIN - {GST_STATES[gstin.slice(0, 2)]}</span>
        : gstinState === "bad" ? <span className="inline-flex items-center gap-1 text-warning"><AlertTriangle className="h-3.5 w-3.5" /> The check digit does not match. Check it against the registration certificate.</span>
        : gstinState === "partial" ? `${gstin.length} of 15 characters` : registered ? "Needed for a registered supplier or customer" : undefined}>
      <CodeInput length={15} kind="gstin" value={gstin} onChange={setGstin} placeholder="33ABCDE1234F1Z5" />
    </Field>
  );
}

/**
 * GST registration, GSTIN (checked as you type, it fills the state and PAN), state, PAN, MSME, bank and TDS
 * of a party. Used by the supplier profile and the party form (Sales → Customers, new supplier from a dropdown).
 */
export function PartyKycFields({ value, onChange, errors = {}, showMsme = true, showTds = true, showBank = true, hideGstin = false }: {
  value: PartyKyc;
  onChange: (patch: PartyKyc) => void;
  errors?: Record<string, string>;
  showMsme?: boolean;
  showTds?: boolean;
  showBank?: boolean;
  /** The form shows <GstinField> itself, among its first fields. */
  hideGstin?: boolean;
}) {
  const gstin = (value.gstin ?? "").toUpperCase();
  const stateMismatch = gstin.length >= 2 && value.state_code && GST_STATES[gstin.slice(0, 2)] && value.state_code !== gstin.slice(0, 2);
  const panMismatch = gstin.length === 15 && value.pan && value.pan.toUpperCase() !== gstin.slice(2, 12);

  return (
    <div className="space-y-5">
      <FieldGroup title="GST and tax identity" cols={2}>
        <Field label="GST registration" className="sm:col-span-2" error={errors.gst_registration}>
          <ChoiceChips value={value.gst_registration || "unregistered"} onChange={(v) => onChange({ gst_registration: String(v) })} options={REGISTRATIONS} />
        </Field>
        {!hideGstin && <GstinField value={value} onChange={onChange} error={errors.gstin} />}
        <Field label="State (place of supply)" error={errors.state_code ?? (stateMismatch ? "The GSTIN is for another state" : undefined)} hint="Taken from the GSTIN. Decides CGST + SGST or IGST.">
          <NativeSelect value={value.state_code ?? ""} onChange={(v) => onChange({ state_code: v || null })} options={GST_STATE_OPTIONS} placeholder="Choose state…" />
        </Field>
        <Field label="PAN" error={errors.pan ?? (panMismatch ? "The PAN does not match the GSTIN" : (value.pan && !isValidPan(value.pan) ? "PAN looks wrong" : undefined))}>
          <CodeInput length={10} value={value.pan ?? ""} onChange={(pan) => onChange({ pan })} placeholder="ABCDE1234F" />
        </Field>
        <Field label="Shipping / godown address" error={errors.shipping_address}>
          <Input value={value.shipping_address ?? ""} onChange={(e) => onChange({ shipping_address: e.target.value })} />
        </Field>
      </FieldGroup>

      {showMsme && (
        <FieldGroup title="MSME" hint="A micro, small or medium supplier must be paid within 45 days" cols={2}>
          <Field label="MSME type"><ChoiceChips value={value.msme_type ?? ""} onChange={(v) => onChange({ msme_type: String(v) || null })} options={MSME} /></Field>
          {value.msme_type && <Field label="Udyam registration no." error={errors.msme_no}><CodeInput length={30} extra="-" value={value.msme_no ?? ""} onChange={(msme_no) => onChange({ msme_no })} placeholder="UDYAM-TN-00-0000000" /></Field>}
        </FieldGroup>
      )}

      {showBank && (
        <FieldGroup title="Bank" hint="for paying the supplier" cols={2}>
          <Field label="Bank name" error={errors.bank_name}><Input value={value.bank_name ?? ""} onChange={(e) => onChange({ bank_name: e.target.value })} /></Field>
          <Field label="Account number" error={errors.bank_account}><Input inputMode="numeric" value={value.bank_account ?? ""} onChange={(e) => onChange({ bank_account: e.target.value.replace(/[^0-9A-Za-z]/g, "") })} className="max-w-xs font-mono" /></Field>
          <Field label="IFSC" error={errors.bank_ifsc ?? (value.bank_ifsc && value.bank_ifsc.length === 11 && !isValidIfsc(value.bank_ifsc) ? "IFSC looks wrong" : undefined)}>
            <CodeInput length={11} value={value.bank_ifsc ?? ""} onChange={(bank_ifsc) => onChange({ bank_ifsc })} placeholder="SBIN0001234" />
          </Field>
        </FieldGroup>
      )}

      {showTds && (
        <FieldGroup title="TDS" hint="deducted when the supplier is paid" cols={2}>
          <Field label="Section"><NativeSelect value={value.tds_section ?? ""} onChange={(v) => onChange({ tds_section: v || null })} options={TDS.filter((t) => t.value)} placeholder="No TDS" /></Field>
          {value.tds_section && <Field label="Rate %" error={errors.tds_rate} hint="0 to 30"><PercentInput value={value.tds_rate ?? ""} max={30} onChange={(tds_rate) => onChange({ tds_rate })} /></Field>}
        </FieldGroup>
      )}

      <Field label="Notes" error={errors.notes}><Textarea rows={2} value={value.notes ?? ""} onChange={(e) => onChange({ notes: e.target.value })} /></Field>
    </div>
  );
}

export default PartyKycFields;
