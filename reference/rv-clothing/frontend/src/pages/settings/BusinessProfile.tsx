import { useEffect, useRef, useState, type ReactNode } from "react";
import { useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { Building2, CalendarDays, FileText, ImagePlus, Landmark, Phone, Save, Trash2, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Panel } from "@/components/erp/Panel";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { CodeInput, SegmentedControl } from "@/components/forms";
import { RecordCombobox } from "@/components/RecordCombobox";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { forgetBusinessProfile } from "@/hooks/useBusinessProfile";
import { api } from "@/lib/api/admin";
import { apiUpload } from "@/lib/api/client";
import { confirmAction } from "@/lib/confirm";
import { errorMessage, isApiError } from "@/lib/api/errors";
import { GST_STATE_OPTIONS, isValidGstin, isValidIfsc, isValidPan, stateLabel } from "@/lib/gst";

interface Profile {
  legal_name: string; trade_name: string; print_name: string; gstin: string; pan: string; state_code: string; state_label: string; address: string; phone: string; email: string; website: string;
  bank_name: string; bank_account: string; bank_ifsc: string; bank_branch: string; upi_id: string; invoice_terms: string; invoice_declaration: string; invoice_footer: string; authorised_signatory: string;
  fy_start_month: number; fy_label: string; print_invoice_copies: number; print_paper: "A4" | "A5"; logo_version: number; logo: string | null; versions: Record<string, number>;
}
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const FIELDS = ["legal_name", "trade_name", "gstin", "pan", "state_code", "address", "phone", "email", "website", "bank_name", "bank_account", "bank_ifsc", "bank_branch", "upi_id",
  "invoice_terms", "invoice_declaration", "invoice_footer", "authorised_signatory", "fy_start_month", "print_invoice_copies", "print_paper"] as const;

const SECTION_ICON: Record<string, LucideIcon> = { Business: Building2, Contact: Phone, "Bank and UPI": Landmark, "Words on bills": FileText, "Financial year and printing": CalendarDays };

/** One card of the profile. */
function Section({ title, hint, cols, children }: { title: string; hint?: string; cols: 1 | 2 | 3; children: ReactNode }) {
  return (
    <Panel title={title} subtitle={hint} icon={SECTION_ICON[title]}>
      <div className={cn("grid grid-cols-1 gap-4", cols === 2 && "sm:grid-cols-2", cols === 3 && "sm:grid-cols-3")}>{children}</div>
    </Panel>
  );
}

/** ST-04 Business Profile — the business's name, GSTIN, address, bank and UPI, invoice wording, financial year and printing, and the logo every print carries. */
export default function BusinessProfile() {
  const { can } = useAuth();
  const manage = can("settings.manage");
  const { data, reload } = useFetch<Profile>("/business-profile");
  const [f, setF] = useState<Profile | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const logoInput = useRef<HTMLInputElement>(null);
  const { markClean } = useUnsavedChanges(!!f && !!data && FIELDS.some((k) => String(f[k] ?? "") !== String(data[k] ?? "")), "business-profile");
  useEffect(() => { if (data) setF(data); }, [data]);
  if (!f) return <Screen code="ST-04" title="Business Profile" description="Loading…"><p className="py-10 text-center text-sm text-muted-foreground">Loading…</p></Screen>;

  const set = (patch: Partial<Profile>) => setF({ ...f, ...patch });
  const dirty = data ? FIELDS.some((k) => String(f[k] ?? "") !== String(data[k] ?? "")) : false;
  // A GSTIN carries the state (first two digits) and the PAN (digits 3-12).
  const onGstin = (raw: string) => {
    const g = raw.toUpperCase().replace(/\s/g, "").slice(0, 15);
    const patch: Partial<Profile> = { gstin: g };
    if (g.length === 15 && isValidGstin(g)) { patch.state_code = g.slice(0, 2); patch.pan = g.slice(2, 12); }
    set(patch);
  };
  const local: Record<string, string> = {};
  if (f.gstin && !isValidGstin(f.gstin)) local.gstin = "This GSTIN is not valid (check the last character)";
  if (f.gstin && isValidGstin(f.gstin) && f.state_code && f.gstin.slice(0, 2) !== f.state_code) local.state_code = `The GSTIN is from ${stateLabel(f.gstin.slice(0, 2))}`;
  if (f.pan && !isValidPan(f.pan)) local.pan = "PAN looks like ABCDE1234F";
  if (f.bank_ifsc && !isValidIfsc(f.bank_ifsc)) local.bank_ifsc = "IFSC looks like SBIN0001234";
  const err = (k: string) => errors[k] ?? local[k];

  const save = async () => {
    if (Object.keys(local).length) { toast.error("Fix the marked fields first"); return; }
    setSaving(true); setErrors({});
    try {
      const body: Record<string, unknown> = Object.fromEntries(FIELDS.map((k) => [k, k === "print_invoice_copies" ? String(f[k]) : f[k] === "" ? null : f[k]]));
      body.trade_name = f.trade_name;
      body.versions = f.versions;
      const r = await api.put<Profile>("/business-profile", body);
      markClean();
      toast.success(r.message ?? "Saved");
      forgetBusinessProfile();
      setF(r.data);
      void reload();
    } catch (e) {
      if (isApiError(e) && e.errors) setErrors(e.errors as Record<string, string>);
      toast.error(errorMessage(e));
    } finally { setSaving(false); }
  };
  const uploadLogo = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 300 * 1024) { toast.error("The logo must be 300 KB or smaller"); return; }
    try {
      const form = new FormData();
      form.append("file", file, file.name);
      await apiUpload("/business-profile/logo", form, {});
      toast.success("Logo saved");
      forgetBusinessProfile();
      void reload();
    } catch (e) { toast.error(errorMessage(e)); }
  };
  const removeLogo = async () => {
    if (!(await confirmAction({ title: "Remove the logo?", body: "Remove the logo from every print?", confirmLabel: "Remove", destructive: true }))) return;
    try { await api.delete("/business-profile/logo"); toast.success("Logo removed"); forgetBusinessProfile(); void reload(); } catch (e) { toast.error(errorMessage(e)); }
  };
  const ro = !manage;
  return (
    <Screen code="ST-04" title="Business Profile" subtitle="Your name, GSTIN, bank and logo on every bill" description="What every invoice, challan, statement and slip prints: names, GSTIN, address, bank and UPI, terms, the financial year and the logo."
      actions={manage ? <Button onClick={save} disabled={!dirty || saving}><Save className="h-4 w-4" /> {saving ? "Saving…" : "Save"}</Button> : undefined}>
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="min-w-0 space-y-5">
          <Section title="Business" cols={2}>
            <Field label="Trade name" required error={err("trade_name")} hint="The name customers know"><Input disabled={ro} value={f.trade_name} onChange={(e) => set({ trade_name: e.target.value })} placeholder="e.g. RV Clothing" /></Field>
            <Field label="Legal name" error={err("legal_name")} hint="As on the GST registration; printed on tax invoices"><Input disabled={ro} value={f.legal_name} onChange={(e) => set({ legal_name: e.target.value })} placeholder="e.g. R. Venkat Clothing Pvt Ltd" /></Field>
            <Field label="GSTIN" error={err("gstin")} hint="Fills the state and the PAN"><CodeInput length={15} kind="gstin" disabled={ro} value={f.gstin} onChange={onGstin} /></Field>
            <Field label="PAN" error={err("pan")}><CodeInput length={10} disabled={ro} value={f.pan} onChange={(v) => set({ pan: v })} /></Field>
            <Field label="State" error={err("state_code")} hint="Decides CGST + SGST or IGST on every invoice">
              <RecordCombobox
                disabled={ro}
                value={f.state_code}
                onChange={(v) => set({ state_code: v })}
                searchPlaceholder="Search state…"
                options={GST_STATE_OPTIONS.map((o) => ({ value: String(o.value), label: o.label }))}
              />
            </Field>
            <Field label="Authorised signatory" error={err("authorised_signatory")}><Input disabled={ro} value={f.authorised_signatory} onChange={(e) => set({ authorised_signatory: e.target.value })} placeholder="e.g. R. Venkat, Proprietor" /></Field>
          </Section>
          <Section title="Contact" cols={3}>
            <Field label="Address" className="sm:col-span-3" error={err("address")}><Textarea disabled={ro} rows={2} value={f.address} onChange={(e) => set({ address: e.target.value })} placeholder="e.g. 14 Anna Salai, Karur 639001" /></Field>
            <Field label="Phone" error={err("phone")}><Input disabled={ro} value={f.phone} onChange={(e) => set({ phone: e.target.value })} placeholder="e.g. +91 98420 12345 / 04324-230123" /></Field>
            <Field label="Email" error={err("email")}><Input disabled={ro} type="email" value={f.email} onChange={(e) => set({ email: e.target.value })} placeholder="e.g. accounts@rvclothing.in" /></Field>
            <Field label="Website" error={err("website")}><Input disabled={ro} value={f.website} onChange={(e) => set({ website: e.target.value })} placeholder="e.g. https://rvclothing.in" /></Field>
          </Section>
          <Section title="Bank and UPI" hint="Printed on invoices, so customers can pay" cols={3}>
            <Field label="Bank" error={err("bank_name")}><Input disabled={ro} value={f.bank_name} onChange={(e) => set({ bank_name: e.target.value })} placeholder="e.g. Karur Vysya Bank" /></Field>
            <Field label="Account number" error={err("bank_account")}><Input disabled={ro} inputMode="numeric" className="max-w-xs font-mono" value={f.bank_account} onChange={(e) => set({ bank_account: e.target.value.replace(/\s/g, "") })} placeholder="e.g. 123456789012" /></Field>
            <Field label="IFSC" error={err("bank_ifsc")}><CodeInput length={11} disabled={ro} value={f.bank_ifsc} onChange={(v) => set({ bank_ifsc: v })} placeholder="e.g. KVBL0001101" /></Field>
            <Field label="Branch" error={err("bank_branch")}><Input disabled={ro} value={f.bank_branch} onChange={(e) => set({ bank_branch: e.target.value })} placeholder="e.g. Karur Main" /></Field>
            <Field label="UPI ID" error={err("upi_id")}><Input disabled={ro} className="max-w-xs" value={f.upi_id} onChange={(e) => set({ upi_id: e.target.value })} placeholder="e.g. rvclothing@kvb" /></Field>
          </Section>
          <Section title="Words on bills" cols={1}>
            <Field label="Terms" error={err("invoice_terms")} hint="Payment terms, interest on late payment, jurisdiction"><Textarea disabled={ro} rows={2} value={f.invoice_terms} onChange={(e) => set({ invoice_terms: e.target.value })} /></Field>
            <Field label="Declaration" error={err("invoice_declaration")} hint="We declare that this invoice shows the actual price of the goods…"><Textarea disabled={ro} rows={2} value={f.invoice_declaration} onChange={(e) => set({ invoice_declaration: e.target.value })} /></Field>
            <Field label="Footer" error={err("invoice_footer")}><Input disabled={ro} value={f.invoice_footer} onChange={(e) => set({ invoice_footer: e.target.value })} placeholder="e.g. Thank you for your business" /></Field>
          </Section>
          <Section title="Financial year and printing" cols={3}>
            <Field label="Financial year starts" hint={`This year: ${f.fy_label}`} error={err("fy_start_month")}><NativeSelect disabled={ro} value={f.fy_start_month} onChange={(v) => set({ fy_start_month: Number(v) })} options={MONTHS.map((m, i) => ({ value: i + 1, label: m }))} /></Field>
            <Field label="Copies of invoices and challans" hint="Original / Duplicate / Triplicate"><SegmentedControl size="sm" value={String(f.print_invoice_copies) as "1" | "2" | "3"} onChange={(v) => !ro && set({ print_invoice_copies: Number(v) })} options={[{ value: "1", label: "1", disabled: ro, hint: ro ? "You can only look at this" : undefined }, { value: "2", label: "2", disabled: ro, hint: ro ? "You can only look at this" : undefined }, { value: "3", label: "3", disabled: ro, hint: ro ? "You can only look at this" : undefined }]} /></Field>
            <Field label="Paper"><SegmentedControl size="sm" value={f.print_paper} onChange={(v) => !ro && set({ print_paper: v })} options={[{ value: "A4", label: "A4", disabled: ro, hint: ro ? "You can only look at this" : undefined }, { value: "A5", label: "A5", disabled: ro, hint: ro ? "You can only look at this" : undefined }]} /></Field>
          </Section>
        </div>
        <div className="min-w-0 space-y-5">
          <Panel title="How it prints" icon={FileText}>
            <div className="paper rounded-md border bg-white p-4 text-black">
              <div className="flex items-start justify-between gap-3 border-b-2 border-black pb-2">
                <div className="flex min-w-0 items-start gap-3">
                  {f.logo && <img src={f.logo} alt="" className="h-12 w-12 shrink-0 object-contain" />}
                  <div className="min-w-0">
                    <p className="text-base font-bold leading-tight">{f.legal_name || f.trade_name || "Business name"}</p>
                    {f.legal_name && f.trade_name && f.legal_name !== f.trade_name && <p className="text-xs">Trade name: {f.trade_name}</p>}
                    <p className="whitespace-pre-line text-xs">{f.address}</p>
                    <p className="text-xs">{[f.phone, f.email, f.website].filter(Boolean).join(" · ")}</p>
                    <p className="text-xs">{f.gstin ? <>GSTIN <strong className="font-mono">{f.gstin}</strong> · </> : null}State {stateLabel(f.state_code)}</p>
                  </div>
                </div>
                <div className="shrink-0 text-right"><p className="text-sm font-bold">TAX INVOICE</p><p className="text-xs text-neutral-500">ORIGINAL FOR RECIPIENT</p></div>
              </div>
              <div className="mt-3 flex justify-between text-xs">
                <div>{(f.bank_account || f.upi_id) && <><p className="font-semibold text-neutral-500">PAY TO</p>{f.bank_account && <p>{f.bank_name || "Bank"} · A/c {f.bank_account}{f.bank_ifsc ? ` · ${f.bank_ifsc}` : ""}</p>}{f.upi_id && <p>UPI {f.upi_id}</p>}</>}</div>
                <div className="text-right"><p>For <strong>{f.legal_name || f.trade_name}</strong></p><p className="pt-6">{f.authorised_signatory || "Authorised signatory"}</p></div>
              </div>
              {f.invoice_footer && <p className="mt-2 border-t pt-1 text-center text-xs text-neutral-500">{f.invoice_footer}</p>}
            </div>
          </Panel>
          <Panel title="Logo" icon={ImagePlus}>
            <div className="flex items-center gap-3">
              <div className="flex h-20 w-20 items-center paper justify-center rounded-md border bg-white">{f.logo ? <img src={f.logo} alt="Business logo" className="max-h-full max-w-full object-contain" /> : <span className="text-xs text-muted-foreground">No logo</span>}</div>
              {manage && <div className="space-y-2">
                <Button size="sm" variant="outline" onClick={() => logoInput.current?.click()}><ImagePlus className="h-4 w-4" /> {f.logo ? "Change" : "Upload"}</Button>
                {f.logo && <Button size="sm" variant="destructiveOutline" onClick={removeLogo}><Trash2 className="h-4 w-4" /> Remove</Button>}
                <p className="text-xs text-muted-foreground">PNG, JPEG or WebP, up to 300 KB.</p>
              </div>}
              <input ref={logoInput} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => { void uploadLogo(e.target.files?.[0]); e.target.value = ""; }} />
            </div>
          </Panel>
        </div>
      </div>
    </Screen>
  );
}
