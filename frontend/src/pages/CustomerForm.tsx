import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { CheckCircle2, FileText, List, Loader2, MapPin, Radio, ReceiptIndianRupee, Save, UserRound } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PhoneField } from "@/components/PhoneField";
import { PHONE_ERROR, isValidPhone } from "@/lib/phone";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { FormPage } from "@/components/FormPage";
import { useUnsavedChanges, useDiscardConfirm } from "@/components/UnsavedChangesGuard";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { CreatableCombobox } from "@/components/ui/creatable-combobox";
import { LocationFields, type LocationValue } from "@/components/LocationFields";
import { customerApi } from "@/lib/api/mptv/customers";
import { DROPDOWN_KEYS } from "@/lib/api/mptv/dropdowns";
import { hubApi } from "@/lib/api/mptv/hubs";
import { rechargePlanApi } from "@/lib/api/mptv/recharges";
import type { Customer } from "@/types/mptv/customers";
import type { Hub } from "@/types/mptv/hubs";
import type { RechargePlan } from "@/types/mptv/recharges";
import "./CustomerForm.css";

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  item?: Customer | null;
  onSuccess: () => void;
}

interface InnerProps {
  item?: Customer | null;
  onSuccess: () => void;
  onCancel: () => void;
  /** "dialog" puts the buttons in a DialogFooter; "page" ends the form with them. */
  mode: "dialog" | "page";
}

const EMPTY = {
  name: "",
  contact_person: "",
  phone: "",
  email: "",
  customer_type: "Cable",
  customer_sub_type: "",
  line_type: "",
  is_cctv: false,
  code: "",
  area: "",
  hub_id: "",
  latitude: "",
  longitude: "",
  address: "",
  city: "",
  district: "",
  state: "Tamil Nadu",
  pincode: "",
  connection_date: "",
  billing_cycle: "monthly_date",
  billing_day: "1",
  billing_anchor_date: "",
  recharge_amount: "",
  plan_id: "",
  status: "active",
  notes: "",
};

/**
 * Customer form (req.md §1.10 / §1.11).
 *
 * Every customer is served by the business directly. The "Belongs To" choice and the
 * operator picker that went with it were removed when operators were severed
 * from customers — see migration 116. §1.6's "exactly one operator or direct"
 * rule no longer has two sides to keep apart.
 */
function CustomerFormInner({ item, onSuccess, onCancel, mode }: InnerProps) {
  const [form, setForm]           = useState(EMPTY);
  const [hubs, setHubs]           = useState<Hub[]>([]);
  const [plans, setPlans]         = useState<RechargePlan[]>([]);
  const [addPlanOpen, setAddPlanOpen] = useState(false);
  const [newPlanName, setNewPlanName] = useState("");
  const [newPlanAmount, setNewPlanAmount] = useState("");
  const [planSaving, setPlanSaving]   = useState(false);
  const [saving, setSaving]       = useState(false);
  /**
   * The form as last loaded or saved.
   *
   * Compared against, rather than a boolean flipped on every keystroke: typing
   * a value and typing it back out again correctly leaves the form clean, and a
   * successful save resets the baseline instead of needing to be remembered.
   */
  const [saved, setSaved]         = useState(EMPTY);

  // On mount, not on an `open` flag: the inner form only exists while it is
  // being shown, in both the dialog and the page.
  useEffect(() => {
    rechargePlanApi.list(true)
      .then((res) => setPlans(res.data ?? []))
      .catch(() => setPlans([]));
  }, []);

  useEffect(() => {
    hubApi.list({ status: "active", per_page: "all" })
      .then((res) => setHubs(res.data ?? []))
      .catch(() => toast.error("Could not load areas — an area is required"));
  }, []);

  useEffect(() => {
    if (item) {
      const loaded = {
        name: item.name ?? "",
        contact_person: item.contact_person ?? "",
        phone: item.phone ?? "",
        email: item.email ?? "",
        customer_type: item.customer_type ?? "Cable",
        customer_sub_type: item.customer_sub_type ?? "",
        line_type: item.line_type ?? "",
        is_cctv: Boolean(item.is_cctv),
        code: item.code ?? "",
        area: item.area ?? "",
        hub_id: item.hub_id ? String(item.hub_id) : "",
        latitude: String(item.latitude ?? ""),
        longitude: String(item.longitude ?? ""),
        address: item.address ?? "",
        city: item.city ?? "",
        district: item.district ?? "",
        state: item.state ?? "Tamil Nadu",
        pincode: item.pincode ?? "",
        connection_date: item.connection_date ?? "",
        billing_cycle: item.billing_cycle ?? "monthly_date",
        billing_day: String(item.billing_day ?? 1),
        billing_anchor_date: item.billing_anchor_date ?? "",
        recharge_amount: item.recharge_amount ? String(item.recharge_amount) : "",
        plan_id: item.plan_id ? String(item.plan_id) : "",
        /*
         * A draft opens on "active", which is the state finishing it produces.
         *
         * The Status picker offers Active and Inactive only — `draft` is set by
         * the Save as Draft button. Loading the literal "draft" into it would
         * select a value it has no option for: the box renders empty, and Save
         * Customer sends "draft" straight back, so a draft could be completed
         * and saved as often as you liked and stay a draft.
         */
        status: !item.status || item.status === "draft" ? "active" : item.status,
        notes: item.notes ?? "",
      };
      setForm(loaded);
      setSaved(loaded);
    } else {
      setForm(EMPTY);
      setSaved(EMPTY);
    }
  }, [item]);

  /*
   * §7.4 — a half-filled customer must not vanish on a mis-click.
   *
   * Keyed per form, so this and the operator form cannot clobber each other's
   * dirty flag when both have been mounted in one session.
   */
  const dirty = !saving && JSON.stringify(form) !== JSON.stringify(saved);
  useUnsavedChanges(dirty, "customer-form");
  const confirmDiscard = useDiscardConfirm();

  /** Called on a successful save: the saved form IS the baseline now. */
  const settle = (next: typeof EMPTY) => setSaved(next);

  const set = (k: keyof typeof EMPTY, v: string | boolean) => setForm((f) => ({ ...f, [k]: v }));

  /** Choosing a plan sets the standing recharge amount; "No plan" leaves it typed. */
  const pickPlan = (planId: string) => {
    const plan = plans.find((p) => String(p.id) === planId);
    setForm((f) => ({
      ...f,
      plan_id: planId,
      recharge_amount: plan ? String(plan.amount) : f.recharge_amount,
    }));
  };

  const saveNewPlan = async () => {
    const name = newPlanName.trim();
    const amount = Number(newPlanAmount);
    if (!name) { toast.error("Plan name is required"); return; }
    if (!(amount > 0)) { toast.error("Plan amount must be greater than 0"); return; }
    setPlanSaving(true);
    try {
      const created = (await rechargePlanApi.create({ name, amount })).data;
      setPlans((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)));
      pickPlan(String(created.id));
      setAddPlanOpen(false);
      setNewPlanName(""); setNewPlanAmount("");
      toast.success("Plan added");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not add the plan");
    } finally {
      setPlanSaving(false);
    }
  };

  /**
   * Sub type belongs to Internet, and only to Internet.
   *
   * Matched case-insensitively because the type list is creatable: somebody can
   * add "internet" alongside the seeded "Internet", and the field would then
   * vanish for a customer who plainly has one.
   */
  const showSubType = form.customer_type.trim().toLowerCase() === "internet";

  /**
   * Changing the type clears a sub type that no longer applies.
   *
   * Without this, Internet → Cable hides the field while its value stays in
   * state, and the save then writes "BSNL" onto a Cable customer — invisible on
   * the form and wrong in every report that groups by sub type. Switching back
   * to Internet starts empty, which is honest: the old answer was to a question
   * that stopped being asked.
   */
  const setCustomerType = (value: string) => {
    const isInternet = value.trim().toLowerCase() === "internet";
    setForm((f) => ({
      ...f,
      customer_type: value,
      customer_sub_type: isInternet ? f.customer_sub_type : "",
    }));
  };
  /** LocationFields patches several keys at once — see its onChange contract. */
  const setLocation = (patch: Partial<LocationValue>) => setForm((f) => ({ ...f, ...patch }));

  /**
   * @param asDraft Save what has been typed and stop asking for the rest.
   *
   * A draft is for the customer whose code has not been allocated yet, or whose
   * coordinates need somebody to stand at the door. Only the name is required;
   * everything else is still CHECKED if it was filled in, because a wrong phone
   * number is wrong whether the record is finished or not. Saving normally
   * later is what turns it into an ordinary customer.
   *
   * Deliberately the same shape as OperatorForm's submitForm — the two forms
   * sit side by side and one of them behaving differently is the bug.
   */
  const submitForm = async (e: React.FormEvent, asDraft = false) => {
    e.preventDefault();

    // §1.10 — mandatory fields when adding a Customer, unless this is a draft.
    if (!form.name.trim()) { toast.error("Customer name is required"); return; }

    if (!asDraft) {
      if (!form.phone.trim())         { toast.error("Phone is required"); return; }
      if (!form.code.trim())          { toast.error("Code is required"); return; }
      if (!form.area.trim())          { toast.error("Area is required"); return; }
      if (!form.customer_type.trim()) { toast.error("Customer Type is required"); return; }
      if (!form.hub_id)               { toast.error("Area is required"); return; }
      if (form.latitude === "" || form.longitude === "") {
        toast.error("Latitude and Longitude are required");
        return;
      }
    }

    // Checked whenever it was filled in, draft or not.
    if (form.phone.trim() && !isValidPhone(form.phone)) { toast.error(PHONE_ERROR); return; }

    // The server refuses this too; catching it here means the person filling
    // the form is told before the round trip discards everything else.
    if (!asDraft && form.billing_cycle === "rolling_30" && !form.billing_anchor_date) {
      toast.error("A 30-day cycle needs a start date to count from");
      return;
    }

    // A draft with no coordinates sends 0,0 — the columns are NOT NULL and the
    // server keeps drafts off the coverage map, so the pair never plots.
    const lat = form.latitude === "" ? 0 : Number(form.latitude);
    const lng = form.longitude === "" ? 0 : Number(form.longitude);
    if (Number.isNaN(lat) || lat < -90 || lat > 90)   { toast.error("Latitude must be between -90 and 90"); return; }
    if (Number.isNaN(lng) || lng < -180 || lng > 180) { toast.error("Longitude must be between -180 and 180"); return; }
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      toast.error("Email is not valid");
      return;
    }

    const payload = {
      name: form.name.trim(),
      contact_person: form.contact_person.trim(),
      phone: form.phone.trim(),
      email: form.email.trim(),
      customer_type: form.customer_type.trim(),
      customer_sub_type: form.customer_sub_type.trim(),
      line_type: (form.line_type || null) as Customer["line_type"],
      is_cctv: form.is_cctv,
      code: form.code.trim(),
      area: form.area.trim(),
      // 0 when a draft has not been given a hub. The server stores that as NULL
      // (migration 174) rather than a hub id that does not exist.
      hub_id: Number(form.hub_id) || 0,
      latitude: lat,
      longitude: lng,
      address: form.address.trim(),
      connection_date: form.connection_date || null,
      billing_cycle: form.billing_cycle as Customer["billing_cycle"],
      billing_day: Number(form.billing_day) || 1,
      // Only meaningful for a rolling cycle; sent as null otherwise so a stale
      // anchor left over from switching cycles cannot linger on the record.
      billing_anchor_date: form.billing_cycle === "rolling_30"
        ? (form.billing_anchor_date || null)
        : null,
      recharge_amount: Number(form.recharge_amount) || 0,
      // The plan drives recharge_amount server-side; null clears it.
      plan_id: form.plan_id ? Number(form.plan_id) : null,
      status: (asDraft ? "draft" : form.status) as Customer["status"],
      notes: form.notes.trim(),
    };

    setSaving(true);
    try {
      if (item) {
        await customerApi.update(item.id, payload);
        toast.success(asDraft ? "Draft saved" : "Customer updated");
      } else {
        await customerApi.create(payload);
        toast.success(asDraft ? "Draft saved" : "Customer created");
      }
      // Clear the dirty flag BEFORE the parent navigates, or leaving a form
      // that just saved cleanly still asks whether to discard it.
      settle(form);
      onSuccess();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(e) => void submitForm(e)} className="customer-form-layout">
      <div className="customer-form-main">
      <section className="customer-form-section customer-form-section--basic space-y-4">
        <div className="customer-form-section-heading">
          <span className="customer-form-section-icon customer-form-section-icon--blue"><UserRound className="h-5 w-5" /></span>
          <div><h2>Basic Information</h2><p>Customer identity and contact details.</p></div>
        </div>
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <Label htmlFor="cust-name">Customer name</Label>
          <Input id="cust-name" value={form.name} onChange={(e) => set("name", e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="cust-code">Code</Label>
          <Input id="cust-code" value={form.code} onChange={(e) => set("code", e.target.value)} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <Label htmlFor="cust-phone">Phone</Label>
          <PhoneField id="cust-phone" value={form.phone} onChange={(v) => set("phone", v)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="cust-contact">Contact person</Label>
          <Input id="cust-contact" value={form.contact_person} onChange={(e) => set("contact_person", e.target.value)} />
        </div>
      </div>
      </section>

      {/* §1.10 / §1.11 — Custom Add, and custom values saved for reuse. */}
      <section className="customer-form-section customer-form-section--network space-y-4">
        <div className="customer-form-section-heading">
          <span className="customer-form-section-icon customer-form-section-icon--violet"><Radio className="h-5 w-5" /></span>
          <div><h2>Connection</h2><p>Connection type, line and start date.</p></div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <Label>Customer Type</Label>
            <CreatableCombobox
              optionsKey={DROPDOWN_KEYS.customerType}
              value={form.customer_type}
              onChange={setCustomerType}
              placeholder="Cable, Internet, Others…"
            />
          </div>
          {/*
            Sub type is an Internet question — which line the connection runs on
            — so it is only asked of an Internet customer. Cable has no sub type,
            and the field is absent rather than shown empty or disabled: a box
            you cannot fill still reads as one you forgot to.
          */}
          {showSubType && (
            <div className="space-y-1.5">
              <Label>Sub Type</Label>
              <CreatableCombobox
                optionsKey={DROPDOWN_KEYS.customerSubType}
                value={form.customer_sub_type}
                onChange={(v) => set("customer_sub_type", v)}
                placeholder="RailWire, BSNL, TIC, TCCL…"
              />
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <Label>Line Type</Label>
            <Select value={form.line_type} onValueChange={(v) => set("line_type", v)}>
              <SelectTrigger><SelectValue placeholder="Select line type" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="local_line">Local Line</SelectItem>
                <SelectItem value="main_line">Main Line</SelectItem>
                <SelectItem value="sub_line">Sub Line</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="cust-connected">Connection date</Label>
            <Input id="cust-connected" type="date" value={form.connection_date}
                   onChange={(e) => set("connection_date", e.target.value)} />
          </div>
        </div>

        <div className="flex items-center justify-between rounded-lg border p-3">
          <div>
            <Label htmlFor="cust-cctv" className="cursor-pointer">CCTV line</Label>
            <p className="text-xs text-muted-foreground mt-0.5">This connection carries a CCTV feed</p>
          </div>
          <Switch id="cust-cctv" checked={form.is_cctv} onCheckedChange={(v) => set("is_cctv", v)} />
        </div>
      </section>

      {/* ── Billing (migration 130) ────────────────────────────────────
          Two cycles, and they need different second questions: a monthly
          customer needs a day of the month, a 30-day customer needs the
          date to count from. Only the relevant one is shown. */}
      <section className="customer-form-section customer-form-section--size space-y-4">
        <div className="customer-form-section-heading">
          <span className="customer-form-section-icon customer-form-section-icon--cyan"><ReceiptIndianRupee className="h-5 w-5" /></span>
          <div><h2>Billing</h2><p>Recharge cycle and amount for this customer.</p></div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <Label>Recharge cycle</Label>
            <Select value={form.billing_cycle} onValueChange={(v) => set("billing_cycle", v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="monthly_date">Same date every month</SelectItem>
                <SelectItem value="rolling_30">Every 30 days</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {form.billing_cycle === "monthly_date" ? (
            <div className="space-y-1.5">
              <Label htmlFor="cust-billing-day">Day of the month</Label>
              <Select value={form.billing_day} onValueChange={(v) => set("billing_day", v)}>
                <SelectTrigger id="cust-billing-day"><SelectValue /></SelectTrigger>
                <SelectContent className="max-h-72">
                  {Array.from({ length: 28 }, (_, i) => String(i + 1)).map((d) => (
                    <SelectItem key={d} value={d}>{d}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {/* Why the list stops at 28 rather than 31. */}
              <p className="text-xs text-muted-foreground">
                1&ndash;28 only &mdash; February has no 29th most years, and a
                date that does not exist has no due date.
              </p>
            </div>
          ) : (
            <div className="space-y-1.5">
              <Label htmlFor="cust-anchor">First cycle starts</Label>
              <Input id="cust-anchor" type="date" value={form.billing_anchor_date}
                     onChange={(e) => set("billing_anchor_date", e.target.value)} />
              <p className="text-xs text-muted-foreground">
                Every cycle after this one starts 30 days later.
              </p>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="cust-plan">Plan</Label>
            <Select
              value={form.plan_id || "none"}
              onValueChange={(v) => {
                if (v === "__add__") { setAddPlanOpen(true); return; }
                pickPlan(v === "none" ? "" : v);
              }}
            >
              <SelectTrigger id="cust-plan"><SelectValue placeholder="No plan" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">No plan (set amount manually)</SelectItem>
                {plans.map((p) => (
                  <SelectItem key={p.id} value={String(p.id)}>{p.name} · ₹{p.amount}</SelectItem>
                ))}
                <SelectItem value="__add__">＋ Add a plan…</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              The plan sets the recharge amount and drives one-click renew.
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="cust-amount">Recharge amount</Label>
            <Input id="cust-amount" type="number" min="0" step="0.01"
                   value={form.recharge_amount} placeholder="0.00"
                   readOnly={!!form.plan_id}
                   className={form.plan_id ? "bg-muted/40" : undefined}
                   onChange={(e) => set("recharge_amount", e.target.value)} />
            <p className="text-xs text-muted-foreground">
              {form.plan_id
                ? "Set by the chosen plan. Switch to “No plan” to type a custom amount."
                : "What they pay each cycle. Used to pre-fill the collection screen."}
            </p>
          </div>
        </div>
      </section>

      <Dialog open={addPlanOpen} onOpenChange={(v) => { if (!planSaving) setAddPlanOpen(v); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Add a plan</DialogTitle></DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="np-name">Plan name</Label>
              <Input id="np-name" value={newPlanName} onChange={(e) => setNewPlanName(e.target.value)}
                     placeholder="e.g. Basic, HD Pack" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="np-amount">Monthly amount (₹)</Label>
              <Input id="np-amount" type="number" min="0" step="0.01" value={newPlanAmount}
                     onChange={(e) => setNewPlanAmount(e.target.value)} placeholder="0.00" />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setAddPlanOpen(false)} disabled={planSaving}>Cancel</Button>
            <Button type="button" onClick={saveNewPlan} disabled={planSaving}>
              {planSaving ? <><Loader2 className="h-4 w-4 animate-spin" /> Adding…</> : "Add plan"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <section className="customer-form-section customer-form-section--location space-y-4">
        <div className="customer-form-section-heading">
          <span className="customer-form-section-icon customer-form-section-icon--purple"><MapPin className="h-5 w-5" /></span>
          <div><h2>Location Details</h2><p>Service address, coordinates and area.</p></div>
        </div>
      <LocationFields value={form} onChange={setLocation} idPrefix="cust" bare />

        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <Label htmlFor="cust-area">Locality</Label>
            <Input id="cust-area" value={form.area} onChange={(e) => set("area", e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label>Area</Label>
            <SearchableSelect
              value={form.hub_id}
              onValueChange={(v) => set("hub_id", v)}
              options={hubs.map((h) => ({
                value: String(h.id),
                label: `${h.name} · ${h.area} (${h.radius_km} km)`,
                keywords: h.hub_code,
              }))}
              placeholder="Select an area"
              searchPlaceholder="Area name, locality or code…"
              emptyText={hubs.length === 0 ? "No active areas" : "No area matches that"}
            />
          </div>
        </div>

      </section>

      <section className="customer-form-section customer-form-section--status space-y-4">
        <div className="customer-form-section-heading">
          <span className="customer-form-section-icon customer-form-section-icon--green"><CheckCircle2 className="h-5 w-5" /></span>
          <div><h2>Status</h2><p>Keep the customer record current and useful to the service team.</p></div>
        </div>
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <Label htmlFor="cust-email">Email</Label>
          <Input id="cust-email" type="email" value={form.email} onChange={(e) => set("email", e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label>Status</Label>
          <Select value={form.status} onValueChange={(v) => set("status", v)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="active">Active</SelectItem>
              <SelectItem value="inactive">Inactive</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {/*
        The Notes field was here and has been removed from the form.

        `notes` is deliberately still carried in state and still sent on save,
        loaded from the record and written back untouched. Dropping it from the
        payload would have made every save from this form blank whatever notes
        the customer already had — removing a field from a form is not the same
        as deleting the data behind it.
      */}
      </section>
      </div>

      {/*
        The "Important Notes" aside stood here and has been removed.

        `.customer-form-layout` is deliberately left as it was — a two-column
        grid whose right track is now empty. Collapsing it to one column would
        widen the form and move every field on the page, and the ask was to take
        this panel away WITHOUT disturbing the alignment of anything else. One
        line reflows it if that is wanted later.
      */}

      {mode === "dialog" ? (
        <DialogFooter className="customer-form-actions">
          <Button type="button" variant="outline" onClick={() => confirmDiscard(onCancel)} disabled={saving}>Cancel</Button>
          <Button type="submit" disabled={saving}>
            {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : "Save"}
          </Button>
        </DialogFooter>
      ) : (
        // Cancel · Save as Draft · Save Customer — the operator form's three,
        // in its order. Save as draft is a submit of the same form through the
        // same handler, so the fields it does keep are validated identically:
        // it lifts the requirement, not the checking.
        <div className="customer-form-actions">
          <Button type="button" variant="outline" disabled={saving}
                  onClick={() => confirmDiscard(onCancel)}>
            Cancel
          </Button>
          {/*
              * Save as Draft, only while there is still a draft to save.
              *
              * A draft is the half-finished state a record starts in — no
              * code allocated yet, no hub decided. Finishing it is a
              * one-way step, and once taken the button is offering to undo
              * something the record has already passed: re-drafting a live
              * customer would pull it back off the coverage map and out of
              * the lists that count it, from a button sitting next to Save.
              *
              * So it shows on a NEW record and on one still in draft, and
              * not once the record is finished.
              */}
          {(!item || item.status === "draft") && (
            <Button type="button" variant="outline" disabled={saving}
                    onClick={(e) => void submitForm(e, true)}>
              <FileText className="h-4 w-4" /> Save as Draft
            </Button>
          )}
          <Button type="submit" disabled={saving}>
            {saving
              ? <><Loader2 className="h-4 w-4 animate-spin mr-1" /> Saving…</>
              : <><Save className="h-4 w-4" /> {item ? "Save Changes" : "Save Customer"}</>}
          </Button>
        </div>
      )}
    </form>
  );
}

/**
 * Dialog form — kept for creating a customer from inside another form without
 * leaving the page. Not how Customers or the detail page open it any more: at
 * twenty-six fields across six sections this is a record, and CLAUDE.md puts a
 * record on a page. It stays because a nested "add a customer while you are in
 * the middle of something else" flow must not navigate away.
 */
export function CustomerForm({ open, onOpenChange, item, onSuccess }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-2xl max-h-[90vh] overflow-y-auto"
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{item ? `Edit ${item.code || item.customer_code}` : "New Customer"}</DialogTitle>
        </DialogHeader>
        <CustomerFormInner
          mode="dialog"
          item={item}
          onSuccess={onSuccess}
          onCancel={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

/**
 * Customer create / edit — a full page, matching the operator form.
 *
 * This used to be a dialog for both create and edit, which meant twenty-six
 * fields in a box that scrolled inside a page that also scrolled, with no
 * address of its own: a half-filled customer could not be linked to, reloaded,
 * or reached with Back, and closing it by mis-clicking lost the lot.
 */
export default function CustomerFormPage() {
  const { id }   = useParams();
  const navigate = useNavigate();
  const isEdit   = !!id;
  // Closing the edit dialog is a way out of the form like any other, so it asks
  // the same "discard your changes?" question the Cancel button asks.
  const confirmDiscard = useDiscardConfirm();

  const [item, setItem]       = useState<Customer | null>(null);
  const [loading, setLoading] = useState(isEdit);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    customerApi.get(id)
      .then((res) => setItem(res.data))
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : "Could not load that customer");
        navigate("/customers", { replace: true });
      })
      .finally(() => setLoading(false));
  }, [id, navigate]);

  // The icon and the list link show on BOTH create and edit. They used to
  // be create-only, because editing had the dialog's own chrome around it;
  // on a page that just leaves the edit header looking half-built.
  const formPage = (
    <FormPage
      title={isEdit ? "Edit Customer" : "New Customer"}
      description={isEdit
        ? "Changes apply everywhere this customer appears."
        : "Added to the Customers list immediately after saving."}
      onBack={() => navigate(isEdit && id ? `/customers/${id}` : "/customers", { replace: true })}
      backLabel={isEdit ? "Customer" : "Customers"}
      className="customer-form-page-surface !rounded-none !border-0 !bg-transparent !shadow-none"
      headerIcon={<span className="customer-form-page-icon" aria-hidden="true"><UserRound className="h-6 w-6" /></span>}
      actions={
        <Button type="button" variant="outline" onClick={() => navigate("/customers", { replace: true })}>
          <List className="h-4 w-4" /> View Customers
        </Button>
      }
    >
      {loading ? (
        <div className="space-y-5">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="grid gap-3 sm:grid-cols-2">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-9 w-full" />
            </div>
          ))}
        </div>
      ) : (
        <CustomerFormInner
          mode="page"
          item={item}
          onSuccess={() => navigate(isEdit && id ? `/customers/${id}` : "/customers", { replace: true })}
          onCancel={() => navigate(isEdit && id ? `/customers/${id}` : "/customers", { replace: true })}
        />
      )}
    </FormPage>
  );

  // Create and edit are both pages. Editing used to open a dialog over the
  // list, so the same form looked like two different features depending on how
  // you arrived; the route is now the single answer either way.
  return formPage;
}
