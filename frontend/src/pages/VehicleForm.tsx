import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Car, FileText, List, Loader2, NotebookPen, Save, Wrench,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { FormPage } from "@/components/FormPage";
import { FormSection } from "@/components/FormSection";
import { StagedEntityDocuments, type EntityDocumentSlot } from "@/components/EntityDocumentsPanel";
import { markFormSaved, useUnsavedChanges, useDiscardConfirm } from "@/components/UnsavedChangesGuard";
import { documentApi } from "@/lib/api/mptv/documents";
import { vehicleApi } from "@/lib/api/mptv/vehicles";
import type { Vehicle } from "@/types/mptv/vehicles";

/**
 * Vehicle create / edit — a full page, both times.
 *
 * The papers and the service schedule used to sit at the bottom of a dialog,
 * below a fold nobody scrolled past, which is how vehicles ended up on the road
 * with no recorded insurance expiry. On a page each group announces itself, and
 * the two dates that stop a vehicle being driven at all sit above the service
 * schedule, which only makes one late.
 */

const EMPTY_VEHICLE = {
  registration: "", make: "", model: "",
  vehicle_type: "bike", status: "active", notes: "",
  // Migration 142 — the same schedule machines have, on the same scale, so the
  // two report through one set of maintenance alerts.
  maintenance_required: false, maintenance_frequency: "monthly", last_maintenance_date: "",
  // Migration 161 — the papers. Blank is a real answer here: "we have not
  // recorded when this expires" is different from "it does not expire", and
  // forcing a date would get an invented one.
  insurance_provider: "", insurance_company: "", insurance_policy_no: "",
  insurance_expiry: "", fitness_expiry: "",
};

/** Mirrors AdminVehicleController::REQUIRED_DOCS before a new vehicle has an id. */
const VEHICLE_DOCUMENT_SLOTS: EntityDocumentSlot[] = [
  { key: "insurance", label: "Insurance certificate" },
  { key: "rc_book", label: "Registration certificate (RC)" },
];

export default function VehicleForm() {
  const { id } = useParams();
  const navigate = useNavigate();
  const isEdit = !!id;
  const confirmDiscard = useDiscardConfirm();

  const [vForm, setVForm]       = useState(EMPTY_VEHICLE);
  const [loading, setLoading]   = useState(isEdit);
  const [saving, setSaving]     = useState(false);
  const [dirty, setDirty]       = useState(false);
  const [registration, setReg]  = useState("");
  const [stagedDocs, setStagedDocs] = useState<Record<string, File>>({});
  // Add mode picks from vehicles bought and not yet set up — the same "choose the
  // item, then fill in what receiving asks" shape the Stock and Asset forms use.
  const [awaiting, setAwaiting] = useState<Vehicle[]>([]);
  const [pickedId, setPickedId] = useState("");
  const [manual, setManual]     = useState(false);
  const picked = awaiting.find((v) => String(v.id) === pickedId) ?? null;

  useUnsavedChanges(dirty, "vehicle-form");

  // The purchases waiting to be set up. Loaded only when adding — editing a
  // vehicle is not an inward. Its registration and papers are captured here, at
  // receiving, rather than retyped off the purchase.
  useEffect(() => {
    if (isEdit) return;
    let cancelled = false;
    vehicleApi.list({ awaiting: "1", per_page: "all" })
      .then((r) => {
        if (cancelled) return;
        const rows = r.data ?? [];
        setAwaiting(rows);
        // Nothing waiting to be received → this is a plain manual entry, so the
        // form is usable straight away rather than demanding a pointless pick.
        if (rows.length === 0) setManual(true);
      })
      .catch(() => { if (!cancelled) { setAwaiting([]); setManual(true); } });
    return () => { cancelled = true; };
  }, [isEdit]);

  /** Picking a purchased vehicle brings the identity the order already recorded. */
  const pickVehicle = (id: string) => {
    setManual(false);
    setPickedId(id);
    const v = awaiting.find((x) => String(x.id) === id);
    if (!v) return;
    setDirty(true);
    setVForm((f) => ({
      ...f,
      make: v.make ?? "",
      model: v.model ?? "",
      vehicle_type: v.vehicle_type ?? "bike",
    }));
  };

  useEffect(() => {
    if (!id) { setVForm(EMPTY_VEHICLE); setStagedDocs({}); setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    vehicleApi.get(id)
      .then((res) => {
        const v = res.data;
        if (cancelled || !v) return;
        setReg(v.registration ?? "");
        setVForm({
          registration: v.registration ?? "",
          make: v.make ?? "",
          model: v.model ?? "",
          vehicle_type: v.vehicle_type ?? "bike",
          status: v.status ?? "active",
          notes: v.notes ?? "",
          maintenance_required: Boolean(v.maintenance_required),
          maintenance_frequency: v.maintenance_frequency ?? "monthly",
          last_maintenance_date: v.last_maintenance_date ?? "",
          insurance_provider: v.insurance_provider ?? "",
          insurance_company: v.insurance_company ?? "",
          insurance_policy_no: v.insurance_policy_no ?? "",
          insurance_expiry: v.insurance_expiry ?? "",
          fitness_expiry: v.fitness_expiry ?? "",
        });
        // Loading the record is not the user typing in it.
        setDirty(false);
      })
      .catch((err) => {
        if (!cancelled) toast.error(err instanceof Error ? err.message : "Could not load this vehicle");
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [id]);

  const setV = (k: keyof typeof EMPTY_VEHICLE, val: string | boolean) => {
    setDirty(true);
    setVForm((f) => ({ ...f, [k]: val }));
  };

  const leave = () => navigate(isEdit && id ? `/vehicles/${id}` : "/vehicles", { replace: true });

  /**
   * Upload the papers staged before the vehicle had an id. Shared by the create
   * and receive paths. A failed document must not disguise a vehicle that saved:
   * it is reported by name, and the record still opens so the paper can be added.
   */
  const uploadStagedDocs = async (targetId: number) => {
    const pending = Object.entries(stagedDocs);
    if (!pending.length) return;
    const failed: string[] = [];
    for (const [category, file] of pending) {
      try {
        await documentApi.uploadEntityDoc("vehicles", targetId, category, file);
      } catch {
        failed.push(VEHICLE_DOCUMENT_SLOTS.find((slot) => slot.key === category)?.label ?? category);
      }
    }
    if (failed.length) {
      toast.error(
        `Vehicle saved, but ${failed.join(" and ")} did not upload. Add ${failed.length > 1 ? "them" : "it"} from the vehicle page.`,
      );
    } else {
      toast.success(`${pending.length} vehicle document${pending.length > 1 ? "s" : ""} uploaded`);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isEdit && !manual && !picked) {
      toast.error("Pick the vehicle you are setting up, or choose to enter one manually");
      return;
    }
    if (!vForm.registration.trim()) { toast.error("Registration number is required"); return; }

    setSaving(true);
    try {
      const payload = {
        ...vForm,
        last_maintenance_date: vForm.last_maintenance_date || null,
        // Empty string clears the date on the server; null would too, but the
        // server reads "" as "clear it" and undefined as "leave it alone", and
        // the form always knows its own answer.
        insurance_expiry: vForm.insurance_expiry || "",
        fitness_expiry: vForm.fitness_expiry || "",
      } as Partial<Vehicle>;

      let targetId: number | undefined;
      if (isEdit && id) {
        await vehicleApi.update(id, payload);
        targetId = Number(id);
        toast.success("Vehicle updated");
      } else if (picked) {
        // The vehicle already exists — it was created when it was ordered. This
        // fills in its plate, papers and service schedule, which is what the
        // server treats as receiving it (it stamps `inwarded_at` and the vehicle
        // joins the fleet). No duplicate record is created.
        await vehicleApi.update(picked.id, { ...payload, status: "active" });
        targetId = picked.id;
        toast.success(`${picked.make} ${picked.model} received`.trim());
        await uploadStagedDocs(targetId);
      } else {
        const res = await vehicleApi.create(payload);
        targetId = res.data?.id;
        toast.success("Vehicle added");
        // Attachments need a vehicle id, so files selected above are staged
        // until the record exists, then uploaded against it.
        if (targetId) await uploadStagedDocs(targetId);
      }
      // markFormSaved before setDirty, not instead of it: the state update is
      // async, so at the instant navigate() runs the guard would still read
      // this form as dirty and block the very navigation the save asked for.
      markFormSaved("vehicle-form");
      setDirty(false);
      navigate(targetId ? `/vehicles/${targetId}` : "/vehicles", { replace: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormPage
      title={isEdit ? `Edit ${registration || "Vehicle"}` : "New Vehicle"}
      description={
        isEdit
          ? "Changes apply everywhere this vehicle appears, including trips already recorded."
          : "Record the vehicle, its papers, and when it is serviced."
      }
      backLabel={isEdit ? "Vehicle" : "Vehicles"}
      onBack={() => confirmDiscard(leave)}
      headerIcon={
        <span
          className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"
          aria-hidden="true"
        >
          <Car className="h-6 w-6" />
        </span>
      }
      actions={
        <Button type="button" variant="outline" onClick={() => confirmDiscard(() => navigate("/vehicles", { replace: true }))}>
          <List className="h-4 w-4" /> View Vehicles
        </Button>
      }
    >
      {loading ? (
        <div className="space-y-5" aria-label="Loading vehicle">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="grid gap-4 sm:grid-cols-2">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ))}
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-6">
          {/* Choose the ordered vehicle first, the way Stock and Assets are
              added: its make and model come from the purchase, and the plate,
              papers and service schedule are filled in below. */}
          {!isEdit && (
            <FormSection
              icon={List}
              title="Which vehicle"
              description="Pick one bought and waiting to be set up, or enter a vehicle that never went through a purchase."
              tone="slate"
            >
              <div className="space-y-1.5">
                <Label htmlFor="v-pick">Vehicle</Label>
                <Select
                  value={manual ? "__manual__" : pickedId}
                  onValueChange={(v) => {
                    if (v === "__manual__") { setManual(true); setPickedId(""); setDirty(true); return; }
                    pickVehicle(v);
                  }}
                >
                  <SelectTrigger id="v-pick">
                    <SelectValue placeholder={awaiting.length ? "Select a purchased vehicle" : "Nothing is waiting to be set up"} />
                  </SelectTrigger>
                  <SelectContent className="max-h-72">
                    {awaiting.map((v) => (
                      <SelectItem key={v.id} value={String(v.id)}>
                        {[v.vehicle_code, [v.make, v.model].filter(Boolean).join(" ")].filter(Boolean).join(" · ") || `Vehicle ${v.id}`}
                      </SelectItem>
                    ))}
                    {/* Not everything was bought through the system: a vehicle
                        that predates it still has to be recordable. */}
                    <SelectItem value="__manual__">Not from a purchase — enter the details myself</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {picked
                    ? "Identity comes from the purchase. Add its number plate, papers and service schedule below."
                    : manual
                      ? "Entering a vehicle that never went through a purchase."
                      : "Vehicles bought through Purchases appear here once ordered."}
                </p>
              </div>
            </FormSection>
          )}

          <FormSection
            icon={Car}
            title="The vehicle"
            description={
              isEdit
                ? "Update the vehicle identity."
                : "Enter the vehicle identity directly."
            }
            tone="blue"
          >
            <div className="space-y-1.5">
              <Label htmlFor="v-reg">Registration number</Label>
              {/* Registration is user-entered raw identity data, not the
                  system-generated VEH code, so it remains correctable. */}
              <Input
                id="v-reg"
                value={vForm.registration}
                placeholder="TN 20 AB 1234"
                autoCapitalize="off"
                spellCheck={false}
                onChange={(e) => setV("registration", e.target.value)}
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="v-make">Make</Label>
                <Input id="v-make" value={vForm.make} onChange={(e) => setV("make", e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="v-model">Model</Label>
                <Input id="v-model" value={vForm.model} onChange={(e) => setV("model", e.target.value)} />
              </div>
            </div>
          </FormSection>

          <FormSection
            icon={Car}
            title="Vehicle type"
            description="How this vehicle is classified."
            tone="cyan"
          >
            <div className="max-w-sm">
              <div className="space-y-1.5">
                <Label htmlFor="v-type">Type</Label>
                <Select value={vForm.vehicle_type} onValueChange={(v) => setV("vehicle_type", v)}>
                  <SelectTrigger id="v-type"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="bike">Bike</SelectItem>
                    <SelectItem value="car">Car</SelectItem>
                    <SelectItem value="van">Van</SelectItem>
                    <SelectItem value="truck">Truck</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </FormSection>

          {/* Migration 161. Kept above the maintenance block because these two
              dates are what stop a vehicle being driven at all, and a service
              that is a week late does not. */}
          <FormSection
            icon={FileText}
            title="Papers"
            description="Insurance and fitness. Blank is a real answer — leave it rather than inventing a date."
            tone="violet"
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="veh-insurer">Insurer</Label>
                <Input id="veh-insurer" value={vForm.insurance_provider}
                       onChange={(e) => setV("insurance_provider", e.target.value)}
                       placeholder="United India, ICICI Lombard…" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="veh-policy-company">Policy company</Label>
                <Input id="veh-policy-company" value={vForm.insurance_company}
                       onChange={(e) => setV("insurance_company", e.target.value)}
                       placeholder="Company the policy is held under" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="veh-policy">Policy number</Label>
                <Input id="veh-policy" value={vForm.insurance_policy_no}
                       onChange={(e) => setV("insurance_policy_no", e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="veh-ins-exp">Insurance expires</Label>
                <Input id="veh-ins-exp" type="date" value={vForm.insurance_expiry}
                       onChange={(e) => setV("insurance_expiry", e.target.value)} />
                <p className="text-xs text-muted-foreground">
                  The renewal date. Leave blank if it is not known yet.
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="veh-fc-exp">Fitness (FC) expires</Label>
                <Input id="veh-fc-exp" type="date" value={vForm.fitness_expiry}
                       onChange={(e) => setV("fitness_expiry", e.target.value)} />
              </div>
            </div>
            {!isEdit && (
              <div className="space-y-2 border-t pt-4">
                <div>
                  <p className="text-sm font-medium text-card-foreground">Vehicle documents</p>
                  <p className="text-xs text-muted-foreground">
                    Choose a PDF or photo of the insurance certificate and RC. They upload automatically after the vehicle is saved.
                  </p>
                </div>
                <StagedEntityDocuments
                  slots={VEHICLE_DOCUMENT_SLOTS}
                  staged={stagedDocs}
                  onChange={(next) => { setStagedDocs(next); setDirty(true); }}
                />
              </div>
            )}
            {isEdit && (
              <p className="text-xs text-muted-foreground">
                Existing certificate files are managed from the vehicle detail page.
              </p>
            )}
          </FormSection>

          <FormSection
            icon={Wrench}
            title="Service schedule"
            description="The same schedule assets use, so both report through one set of alerts."
            tone="amber"
          >
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div className="pr-4">
                <p className="text-sm font-medium text-card-foreground">Needs scheduled maintenance</p>
                <p className="text-xs text-muted-foreground">
                  The next date is recomputed from the last one whenever the frequency changes.
                </p>
              </div>
              <Switch checked={vForm.maintenance_required}
                      onCheckedChange={(v) => setV("maintenance_required", v)} />
            </div>

            {/* Shown only when it is switched on: a frequency for a vehicle
                nobody services is a number that means nothing. */}
            {vForm.maintenance_required && (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="v-freq">Frequency</Label>
                  <Select value={vForm.maintenance_frequency}
                          onValueChange={(v) => setV("maintenance_frequency", v)}>
                    <SelectTrigger id="v-freq"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="monthly">Monthly once</SelectItem>
                      <SelectItem value="quarterly">Quarterly once</SelectItem>
                      <SelectItem value="half_yearly">Every 6 months</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="v-lastmaint">Last maintenance date</Label>
                  <Input id="v-lastmaint" type="date" value={vForm.last_maintenance_date}
                         onChange={(e) => setV("last_maintenance_date", e.target.value)} />
                </div>
              </div>
            )}
          </FormSection>

          <FormSection
            icon={NotebookPen}
            title="Notes"
            description="Anything worth knowing about this vehicle."
            tone="slate"
          >
            <Input id="v-notes" value={vForm.notes} onChange={(e) => setV("notes", e.target.value)} />
          </FormSection>

          <div className="flex items-center justify-start gap-2 pt-4">
            <Button type="button" variant="outline" onClick={() => confirmDiscard(leave)} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving
                ? <><Loader2 className="h-4 w-4 animate-spin mr-1" /> Saving…</>
                : <><Save className="h-4 w-4" /> {isEdit ? "Save Changes" : "Save Vehicle"}</>}
            </Button>
          </div>
        </form>
      )}
    </FormPage>
  );
}
