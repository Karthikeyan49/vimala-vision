import { useEffect, useState } from "react";
import { Download, FileSpreadsheet, Loader2, Save } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch } from "@/lib/api/client";
import { BRAND } from "@/brand";
import { loadCompanyProfile } from "@/lib/companyProfile";

interface SettingsPayload {
  company_name: string;
  company_email: string;
  company_phone: string;
  company_address: string;
  escalation_timer_1_minutes: number;
  escalation_timer_2_minutes: number;
  /** v2 §2.6 — minutes from midnight, so the input is a plain <input type="time">. */
  hr_day_start_minutes: number;
  hr_day_end_minutes: number;
  hr_grace_minutes: number;
  ticket_window_start_minutes: number;
  ticket_window_end_minutes: number;
  /** Are the prices typed on a sale already GST-inclusive? See the field. */
  mptv_prices_include_gst: boolean;
  /** Default terms printed on sales and purchase PDFs (migration 207). Each order can override its own. */
  mptv_sales_terms: string;
  mptv_purchase_terms: string;
}

/**
 * Settings — company profile plus the two escalation timers of req.md §2.5.
 *
 * §2.5 states the timers are configurable in a 30–60 minute range. The bounds
 * are enforced here and again in AdminSettingsController, which rejects a value
 * outside the range with a 422 rather than silently clamping it.
 */
export default function Settings() {
  const [form, setForm]       = useState<SettingsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving]   = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ data: Partial<SettingsPayload> }>("/admin/settings");
      setForm({
        company_name:    res.data.company_name    ?? BRAND.name,
        company_email:   res.data.company_email   ?? "",
        company_phone:   res.data.company_phone   ?? "",
        company_address: res.data.company_address ?? "",
        escalation_timer_1_minutes: Number(res.data.escalation_timer_1_minutes ?? 30),
        escalation_timer_2_minutes: Number(res.data.escalation_timer_2_minutes ?? 60),
        hr_day_start_minutes: Number(res.data.hr_day_start_minutes ?? 540),
        hr_day_end_minutes:   Number(res.data.hr_day_end_minutes ?? 1080),
        hr_grace_minutes:     Number(res.data.hr_grace_minutes ?? 10),
        ticket_window_start_minutes: Number(res.data.ticket_window_start_minutes ?? 480),
        ticket_window_end_minutes:   Number(res.data.ticket_window_end_minutes ?? 1200),
        mptv_prices_include_gst: res.data.mptv_prices_include_gst !== false,
        mptv_sales_terms:    res.data.mptv_sales_terms ?? "",
        mptv_purchase_terms: res.data.mptv_purchase_terms ?? "",
      });
    } catch (err) {
      toast.error("Failed to load settings: " + (err instanceof Error ? err.message : "Unknown error"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const set = <K extends keyof SettingsPayload>(k: K, v: SettingsPayload[K]) =>
    setForm((f) => (f ? { ...f, [k]: v } : f));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;

    if (!form.company_name.trim()) { toast.error("Company name is required"); return; }
    if (form.company_email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.company_email.trim())) {
      toast.error("Company email is not valid");
      return;
    }

    const t1 = Number(form.escalation_timer_1_minutes);
    const t2 = Number(form.escalation_timer_2_minutes);
    if (!(t1 >= 30 && t1 <= 60)) { toast.error("The accept timer must be between 30 and 60 minutes"); return; }
    if (!(t2 >= 30 && t2 <= 60)) { toast.error("The resolve timer must be between 30 and 60 minutes"); return; }
    if (t2 < t1) { toast.error("The resolve timer cannot be shorter than the accept timer"); return; }

    setSaving(true);
    try {
      await apiFetch("/admin/settings", {
        method: "PUT",
        body: JSON.stringify({
          company_name:    form.company_name.trim(),
          company_email:   form.company_email.trim(),
          company_phone:   form.company_phone.trim(),
          company_address: form.company_address.trim(),
          escalation_timer_1_minutes: t1,
          escalation_timer_2_minutes: t2,
          hr_day_start_minutes: form.hr_day_start_minutes,
          hr_day_end_minutes:   form.hr_day_end_minutes,
          hr_grace_minutes:     form.hr_grace_minutes,
          ticket_window_start_minutes: form.ticket_window_start_minutes,
          ticket_window_end_minutes:   form.ticket_window_end_minutes,
          mptv_prices_include_gst:     form.mptv_prices_include_gst,
          mptv_sales_terms:    form.mptv_sales_terms.trim(),
          mptv_purchase_terms: form.mptv_purchase_terms.trim(),
        }),
      });
      toast.success("Settings saved");
      // The PDFs read the cached profile; refresh it so the new terms print now.
      void loadCompanyProfile();
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  if (loading || !form) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-9 w-48" />
        <Skeleton className="h-64 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Settings</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Company details, the ticket escalation timers and upload templates.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        <div className="bg-card rounded-xl border shadow-sm">
          <div className="p-4 border-b">
            <h2 className="text-base font-semibold text-card-foreground">Company</h2>
          </div>
          <div className="p-4 space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="set-name">Company name</Label>
              <Input id="set-name" value={form.company_name}
                     onChange={(e) => set("company_name", e.target.value)} />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="set-phone">Phone</Label>
                <Input id="set-phone" value={form.company_phone} inputMode="tel"
                       onChange={(e) => set("company_phone", e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="set-email">Email</Label>
                <Input id="set-email" type="email" value={form.company_email}
                       onChange={(e) => set("company_email", e.target.value)} />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="set-address">Address</Label>
              <Textarea id="set-address" rows={3} value={form.company_address}
                        onChange={(e) => set("company_address", e.target.value)} />
            </div>
          </div>
        </div>

        {/* Migration 207 — printed at the foot of the PDFs. */}
        <div className="bg-card rounded-xl border shadow-sm">
          <div className="p-4 border-b">
            <h2 className="text-base font-semibold text-card-foreground">Terms &amp; conditions</h2>
            <p className="text-xs text-muted-foreground mt-1">
              The defaults printed on sales and purchase documents. Any sales order or purchase order
              can change them for itself; the ones nobody changed follow what is set here.
            </p>
          </div>
          <div className="p-4 grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="set-sales-terms">Sales terms</Label>
              <Textarea id="set-sales-terms" rows={6} maxLength={4000} value={form.mptv_sales_terms}
                        placeholder={"1. Goods once sold will not be taken back.\n2. Warranty as per manufacturer."}
                        onChange={(e) => set("mptv_sales_terms", e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="set-purchase-terms">Purchase terms</Label>
              <Textarea id="set-purchase-terms" rows={6} maxLength={4000} value={form.mptv_purchase_terms}
                        placeholder={"1. Quote our PO number on your invoice.\n2. Deliver to the address above."}
                        onChange={(e) => set("mptv_purchase_terms", e.target.value)} />
            </div>
          </div>
        </div>

        {/* §2.5 */}
        <div className="bg-card rounded-xl border shadow-sm">
          <div className="p-4 border-b">
            <h2 className="text-base font-semibold text-card-foreground">Ticket escalation</h2>
            <p className="text-xs text-muted-foreground mt-1">
              The two stages of the escalation chain. Allowed range: 30–60 minutes, and the
              second cannot be shorter than the first.
            </p>
          </div>
          <div className="p-4 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="set-t1">1st timer — technician has not accepted (minutes)</Label>
                <Input
                  id="set-t1" type="number" min={30} max={60} step={1}
                  value={form.escalation_timer_1_minutes}
                  onChange={(e) => set("escalation_timer_1_minutes", Number(e.target.value))}
                />
                <p className="text-xs text-muted-foreground">
                  Counted from the moment the ticket is assigned. A job the Field Technician has
                  not accepted by then escalates to L2, who sees it on their dashboard at sign-in.
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="set-t2">2nd timer — L2 has not resolved (minutes)</Label>
                <Input
                  id="set-t2" type="number" min={30} max={60} step={1}
                  value={form.escalation_timer_2_minutes}
                  onChange={(e) => set("escalation_timer_2_minutes", Number(e.target.value))}
                />
                <p className="text-xs text-muted-foreground">
                  Counted from the moment it reached L2 — not from when the ticket was raised.
                  Still unresolved by then and it escalates again to L3.
                </p>
              </div>
            </div>

            {/* v2 §2.6 — the hours tickets are expected in. Stored as minutes
                from midnight; rendered as a time input because nobody thinks
                in minutes-from-midnight. */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-t pt-4">
              <div className="space-y-1.5">
                <Label htmlFor="set-tw-start">Ticket window opens</Label>
                <Input
                  id="set-tw-start" type="time"
                  value={minutesToTime(form.ticket_window_start_minutes)}
                  onChange={(e) => set("ticket_window_start_minutes", timeToMinutes(e.target.value))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="set-tw-end">Ticket window closes</Label>
                <Input
                  id="set-tw-end" type="time"
                  value={minutesToTime(form.ticket_window_end_minutes)}
                  onChange={(e) => set("ticket_window_end_minutes", timeToMinutes(e.target.value))}
                />
              </div>
            </div>

          </div>
        </div>

        {/* The working day the attendance register is judged against.

            This did not exist. `hr_day_start_minutes` was read by the attendance
            controller with a hard-coded 9am default and was set by nothing — no
            screen, no migration, no seed — so "late" meant "after 09:00" for
            every role with no way to change it, no grace, and no end of day at
            all to measure a short day against. */}
        <div className="bg-card rounded-xl border shadow-sm">
          <div className="p-4 border-b">
            <h2 className="text-base font-semibold text-card-foreground">Working hours</h2>
            <p className="text-xs text-muted-foreground mt-1">
              The day attendance is measured against. Lateness is counted from the start
              plus the grace period, and a short day from the end.
            </p>
          </div>
          <div className="p-4 grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="set-hr-start">Day starts</Label>
              <Input
                id="set-hr-start" type="time"
                value={minutesToTime(form.hr_day_start_minutes)}
                onChange={(e) => set("hr_day_start_minutes", timeToMinutes(e.target.value))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="set-hr-end">Day ends</Label>
              <Input
                id="set-hr-end" type="time"
                value={minutesToTime(form.hr_day_end_minutes)}
                onChange={(e) => set("hr_day_end_minutes", timeToMinutes(e.target.value))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="set-hr-grace">Grace (minutes)</Label>
              <Input
                id="set-hr-grace" type="number" min={0} max={240} step={1}
                value={form.hr_grace_minutes}
                onChange={(e) => set("hr_grace_minutes", Number(e.target.value))}
              />
            </div>
            <p className="sm:col-span-3 text-xs text-muted-foreground">
              Somebody arriving inside the grace period is on time, not late.
              A check-in after the day has ended is recorded but not counted as
              lateness — an overnight callout is not somebody who turned up
              fourteen hours late, which is what the register used to say.
              Half a day is half this span, so it moves with the hours you set.
            </p>
          </div>
        </div>

        <div className="flex justify-end">
          <Button type="submit" disabled={saving}>
            {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : <><Save className="h-4 w-4" /> Save settings</>}
          </Button>
        </div>
      </form>

      {/* Outside the form: downloading a template is not a settings change. */}
      <div className="bg-card rounded-xl border shadow-sm">
        <div className="p-4 border-b">
          <h2 className="text-base font-semibold text-card-foreground">Upload templates</h2>
          <p className="text-xs text-muted-foreground mt-1">
            Blank Excel sheets to fill in and upload, instead of typing entries one at a time.
          </p>
        </div>
        <div className="p-4">
          <div className="flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary" aria-hidden>
                <FileSpreadsheet className="h-5 w-5" />
              </span>
              <div>
                <p className="text-sm font-medium text-card-foreground">Serial numbers</p>
                <p className="text-xs text-muted-foreground">
                  One serial number per row — receiving 100 set-top boxes means 100 rows. Upload it with
                  "Upload serials" on Receive goods (Purchase) or Add Stock (Inventory). Make, expiry and
                  service columns are optional and read only for assets.
                </p>
              </div>
            </div>
            <Button type="button" variant="outline" className="shrink-0" onClick={downloadTemplate}>
              <Download className="h-4 w-4" /> Download template
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The serial-number sheet; the spreadsheet library loads only when asked for. */
async function downloadTemplate() {
  try {
    const { downloadSerialTemplate } = await import("@/lib/serialSheet");
    downloadSerialTemplate();
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "Could not create the template");
  }
}

/** 480 → "08:00". The settings API speaks minutes; the input speaks HH:MM. */
function minutesToTime(mins: number): string {
  const m = Math.max(0, Math.min(1440, Number(mins) || 0));
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** "08:00" → 480. */
function timeToMinutes(value: string): number {
  const [h, m] = (value || "0:0").split(":").map((n) => parseInt(n, 10) || 0);
  return Math.max(0, Math.min(1440, h * 60 + m));
}
