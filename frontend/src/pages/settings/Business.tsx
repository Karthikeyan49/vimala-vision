import { useRef, useState } from "react";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormPageLoading, FormRoute } from "@/components/erp/formSurface";
import { FormSummary } from "@/components/erp/FormSections";
import { ChoiceChips, CodeInput, FieldGroup, NumberStepper, PercentInput, PhoneInput, SegmentedControl, TimeInput } from "@/components/forms";
import { Field } from "@/components/list/Field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { loadCompanyProfile } from "@/lib/companyProfile";

type Values = Record<string, string>;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((label, i) => ({ value: String(i), label }));
const toTime = (m: string) => (m === "" ? "" : `${String(Math.floor(Number(m) / 60)).padStart(2, "0")}:${String(Number(m) % 60).padStart(2, "0")}`);
const toMinutes = (t: string) => { const [h, m] = t.split(":").map(Number); return Number.isFinite(h) ? String(h * 60 + (m || 0)) : ""; };

/** Settings, Business. What the owner or the auditor has not decided yet stays empty and says so. */
export default function Business() {
  const { data, error, reload } = useFetch<Values>("/admin/settings");
  const navigate = useNavigate();
  const saved = useRef(false);
  const [round, setRound] = useState(0);
  if (!data) return <FormPageLoading error={error} what="the settings" />;
  return <FormRoute backTo="/" backLabel="Dashboard"><BusinessForm key={round} initial={data} onSaved={() => { saved.current = true; }}
    onClose={() => { if (!saved.current) { navigate("/"); return; } saved.current = false; void reload().then(() => setRound((n) => n + 1)); }} /></FormRoute>;
}

/** Stays open after saving: the settings are one page, not a record of a list. */
function BusinessForm({ initial, onClose, onSaved }: { initial: Values; onClose: () => void; onSaved: () => void }) {
  const { canEdit } = useAuth();
  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (key: string) => (v: string) => setForm((f) => ({ ...f, [key]: v }));
  const box = (key: string) => ({ value: form[key] ?? "", onChange: (e: { target: { value: string } }) => set(key)(e.target.value) });
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Business" submitLabel="Save settings" size="lg" disabled={!canEdit("settings")} onFieldErrors={setErrors}
      summary={<FormSummary title="Still to be set" rows={[
        { label: "GST bill covers", value: form.gst_bill_covers ? (form.gst_bill_covers === "full" ? "Full recharge" : "Only our share") : <span className="text-warning">Not set</span> },
        { label: "GSTIN", value: form.gstin || <span className="text-warning">Not set</span> }, { label: "Weekly off", value: form.weekly_off ? DAYS.filter((d) => form.weekly_off.split(",").includes(d.value)).map((d) => d.label).join(", ") : <span className="text-warning">Not set</span> },
      ]} />}
      onSubmit={async ({ idempotencyKey }) => { setErrors({}); const r = await api.put<Values>("/admin/settings", form, { idempotencyKey }); onSaved(); void loadCompanyProfile(); return r; }}>
      <FieldGroup title="Company" hint="Printed on bills and orders">
        <Field label="Company name" required error={errors.company_name}><Input {...box("company_name")} /></Field>
        <Field label="Phone" error={errors.company_phone}><PhoneInput value={form.company_phone} onChange={set("company_phone")} /></Field>
        <Field label="Address" className="sm:col-span-2"><Textarea rows={2} {...box("company_address")} /></Field>
        <Field label="Email" error={errors.company_email}><Input type="email" {...box("company_email")} /></Field>
        <Field label="Line under the name"><Input {...box("company_subtitle")} /></Field>
      </FieldGroup>
      <FieldGroup title="GST" hint="Ask the auditor before the first GST month">
        <Field label="GSTIN" error={errors.gstin}><CodeInput value={form.gstin} onChange={set("gstin")} length={15} kind="gstin" /></Field>
        <Field label="GST rate" required error={errors.gst_rate}><PercentInput value={form.gst_rate} onChange={set("gst_rate")} /></Field>
        <Field label="The recharge bill covers" error={errors.gst_bill_covers} hint="Until this is chosen, the GST pages show no tax" className="sm:col-span-2">
          <SegmentedControl ariaLabel="The recharge bill covers" value={form.gst_bill_covers || null} onChange={set("gst_bill_covers")} options={[{ value: "full", label: "Full recharge" }, { value: "share", label: "Only our share" }]} /></Field>
        <Field label="SAC for recharge" hint="For the HSN summary"><Input {...box("recharge_sac")} maxLength={8} inputMode="numeric" /></Field>
        <Field label="State code" required error={errors.mptv_place_of_supply} hint="33 is Tamil Nadu"><CodeInput value={form.mptv_place_of_supply} onChange={set("mptv_place_of_supply")} length={2} digitsOnly /></Field>
      </FieldGroup>
      <FieldGroup title="Working day" hint="Used for late arrival and lunch over the limit">
        <Field label="Morning time" required error={errors.punch_in_time}><TimeInput value={toTime(form.punch_in_time)} onChange={(v) => set("punch_in_time")(toMinutes(v))} /></Field>
        <Field label="Evening time" required error={errors.punch_out_time}><TimeInput value={toTime(form.punch_out_time)} onChange={(v) => set("punch_out_time")(toMinutes(v))} /></Field>
        <Field label="Lunch" required error={errors.lunch_minutes}><NumberStepper value={form.lunch_minutes} onChange={set("lunch_minutes")} uom="minutes" min={0} max={240} /></Field>
        <Field label="Late after" required error={errors.late_grace_minutes} hint="Minutes past the morning time"><NumberStepper value={form.late_grace_minutes} onChange={set("late_grace_minutes")} uom="minutes" min={0} max={120} /></Field>
        <Field label="Weekly off" error={errors.weekly_off} hint="Nobody is marked absent on these days" className="sm:col-span-2"><ChoiceChips ariaLabel="Weekly off" multiple value={form.weekly_off ? form.weekly_off.split(",") : []} onChange={(v) => set("weekly_off")(Array.isArray(v) ? v.join(",") : v)} options={DAYS} /></Field>
      </FieldGroup>
      <FieldGroup title="Bank account and terms" collapsible summary="Printed on bills and orders">
        <Field label="Bank"><Input {...box("company_bank_name")} /></Field>
        <Field label="Branch"><Input {...box("company_bank_branch")} /></Field>
        <Field label="Account number"><Input {...box("company_bank_account")} /></Field>
        <Field label="IFSC"><CodeInput value={form.company_bank_ifsc} onChange={set("company_bank_ifsc")} length={11} /></Field>
        <Field label="Terms on a sale" className="sm:col-span-2"><Textarea rows={3} {...box("mptv_sales_terms")} /></Field>
        <Field label="Terms on a purchase order" className="sm:col-span-2"><Textarea rows={3} {...box("mptv_purchase_terms")} /></Field>
      </FieldGroup>
    </FormDialog>
  );
}
