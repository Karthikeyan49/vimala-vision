import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Building2,
  CheckCircle2,
  FileText,
  Hash,
  List,
  Loader2,
  Mail,
  Map,
  MapPin,
  Network,
  Phone,
  Save,
  ShieldCheck,
  UserRound,
  UsersRound,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PhoneField } from "@/components/PhoneField";
import { PHONE_ERROR, isValidPhone } from "@/lib/phone";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { FormPage } from "@/components/FormPage";
import { useUnsavedChanges, useDiscardConfirm } from "@/components/UnsavedChangesGuard";
import { RecordCombobox, type ComboOption } from "@/components/RecordCombobox";
import { LocationFields, type LocationValue } from "@/components/LocationFields";
import { OperatorDocuments, OPERATOR_UPLOAD_SLOTS } from "@/components/OperatorDocuments";
import { OperatorInternetCounts, type InternetCounts } from "@/components/OperatorInternetCounts";
import { documentApi } from "@/lib/api/mptv/documents";
import { employeeApi } from "@/lib/api/mptv/employees";
import { hubApi } from "@/lib/api/mptv/hubs";
import { operatorApi } from "@/lib/api/mptv/operators";
import type { Employee } from "@/types/mptv/employees";
import type { Hub } from "@/types/mptv/hubs";
import type { Operator } from "@/types/mptv/operators";
import "./OperatorForm.css";

/**
 * Operator create / edit — a full page, not a dialog.
 *
 * It was a dialog while there were sixteen fields. The client's own operator
 * sheet carries thirty, in six groups that mean different things — network IDs,
 * KYC, where they are, how big their network is — and thirty fields scrolling
 * inside a modal is a form nobody finishes. The groups below are the sheet's
 * own, so somebody copying a row across reads down it in order.
 *
 * Mandatory (req.md §1.9): name, TCCL ID, area, phone, hub, latitude,
 * longitude. Everything else is genuinely optional — the sheet has an email for
 * eleven operators out of 827, and a form that insisted would just collect lies.
 */

/** The eight real ones. Matches AdminOperatorController::BLOOD_GROUPS. */
const BLOOD_GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"];

const EMPTY = {
  name: "",
  contact_person: "",
  phone: "",
  email: "",
  code: "",
  area: "",
  hub_id: "",
  latitude: "",
  longitude: "",
  address: "",
  city: "",
  taluk: "",
  district: "",
  state: "Tamil Nadu",
  pincode: "",
  status: "active",
  notes: "",
  // Network IDs
  tcoa_id: "",
  tic_id: "",
  railwire_id: "",
  bsnl_id: "",
  network_name: "",
  // KYC
  aadhaar_no: "",
  pan_no: "",
  // Migration 160 — the buyer on a tax invoice. Blank is valid: it means
  // unregistered, and the document says so rather than leaving a gap.
  gstin: "",
  date_of_birth: "",
  blood_group: "",
  // Service + network size
  service_incharge_id: "",
  stb_count: "",
  setup_box_count: "",
  activated_count: "",
  deactivated_count: "",
};

/*
 * The internet counts are held apart from the flat string map above because
 * they are a map of their own — one entry per provider, and which providers
 * exist is decided by a list the client edits, not by this file.
 *
 * `internet_count` and `railwire_count` are NOT here any more. Both are derived
 * from these rows by the server on every save, so a form that also sent them
 * would be offering a second, disagreeing answer.
 */
type FormState = typeof EMPTY & { internet_breakdown: InternetCounts };

const EMPTY_FORM: FormState = { ...EMPTY, internet_breakdown: {} };

function fromOperator(item: Operator): FormState {
  return {
    name: item.name ?? "",
    contact_person: item.contact_person ?? "",
    phone: item.phone ?? "",
    email: item.email ?? "",
    code: item.code ?? "",
    area: item.area ?? "",
    hub_id: item.hub_id ? String(item.hub_id) : "",
    latitude: String(item.latitude ?? ""),
    longitude: String(item.longitude ?? ""),
    address: item.address ?? "",
    city: item.city ?? "",
    taluk: item.taluk ?? "",
    district: item.district ?? "",
    state: item.state ?? "Tamil Nadu",
    pincode: item.pincode ?? "",
    /*
     * A draft opens on "active", which is the state finishing it produces.
     *
     * `draft` is set by the Save as Draft button, never by the Status picker —
     * the picker offers Active and Inactive only. Loading the literal "draft"
     * into it therefore selected a value it has no option for: the box rendered
     * empty, and Save Operator sent "draft" straight back, so a draft could be
     * completed and saved as often as you liked and stayed a draft. Defaulting
     * to active makes the ordinary save the thing that promotes it, and Save as
     * Draft still keeps it a draft.
     */
    status: !item.status || item.status === "draft" ? "active" : item.status,
    notes: item.notes ?? "",
    tcoa_id: item.tcoa_id ?? "",
    tic_id: item.tic_id ?? "",
    railwire_id: item.railwire_id ?? "",
    bsnl_id: item.bsnl_id ?? "",
    network_name: item.network_name ?? "",
    aadhaar_no: item.aadhaar_no ?? "",
    pan_no: item.pan_no ?? "",
    gstin: item.gstin ?? "",
    date_of_birth: item.date_of_birth ?? "",
    blood_group: item.blood_group ?? "",
    // 0 means unassigned on the wire; the form spells that as an empty select.
    service_incharge_id: item.service_incharge_id ? String(item.service_incharge_id) : "",
    stb_count: String(item.stb_count ?? 0),
    setup_box_count: String(item.setup_box_count ?? 0),
    activated_count: String(item.activated_count ?? 0),
    deactivated_count: String(item.deactivated_count ?? 0),
    // Only the detail read carries the breakdown; a list row has null, which is
    // "not fetched" rather than "none" — see the type.
    internet_breakdown: Object.fromEntries(
      (item.internet_breakdown ?? []).map((row) => [row.provider, String(row.count)]),
    ),
  };
}

/** "" and "0" both mean none; anything else is a count. */
function toCount(v: string): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export default function OperatorFormPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const isEdit = Boolean(id);

  const [form, setForm]     = useState<FormState>(EMPTY_FORM);
  const [hubs, setHubs]     = useState<Hub[]>([]);
  const [staff, setStaff]   = useState<Employee[]>([]);
  const [loading, setLoading] = useState(isEdit);
  const [saving, setSaving]   = useState(false);
  /*
   * Was this record a draft when it was loaded?
   *
   * It cannot be read off `form`: fromOperator() deliberately maps a `draft`
   * status to `active`, because the Status picker offers Active and Inactive
   * only and loading the literal "draft" into it would let a completed draft
   * save itself straight back to draft. That mapping is right — it just means
   * the form state no longer knows, so the answer is kept here.
   */
  const [wasDraft, setWasDraft] = useState(false);
  /**
   * The form as it was last loaded or saved. Comparing against it — rather
   * than tracking a boolean on every keystroke — means typing a value and
   * typing it back out again correctly leaves the form clean.
   */
  const [saved, setSaved]     = useState<FormState>(EMPTY_FORM);

  const dirty = !loading && !saving && JSON.stringify(form) !== JSON.stringify(saved);
  useUnsavedChanges(dirty, "operator-form");
  const confirmDiscard = useDiscardConfirm();
  const [code, setCode]       = useState<string>("");

  useEffect(() => {
    hubApi.list({ status: "active", per_page: "all" })
      .then((res) => setHubs(res.data ?? []))
      .catch(() => toast.error("Could not load hubs — a hub is required"));
    employeeApi.list({ status: "active", per_page: "all" })
      .then((res) => setStaff(res.data ?? []))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!id) { setForm(EMPTY_FORM); setSaved(EMPTY_FORM); setLoading(false); return; }
    setLoading(true);
    operatorApi.get(id)
      .then((res) => {
        if (!res.data) throw new Error("Operator not found");
        setForm(fromOperator(res.data));
        setSaved(fromOperator(res.data));
        setWasDraft(res.data.status === "draft");
        setCode(res.data.code || res.data.operator_code);
      })
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : "Could not load this operator");
        navigate("/operators", { replace: true });
      })
      .finally(() => setLoading(false));
  }, [id, navigate]);

  const set = (k: keyof typeof EMPTY, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const setBreakdown = (next: InternetCounts) =>
    setForm((f) => ({ ...f, internet_breakdown: next }));
  /** LocationFields patches several keys at once — see its onChange contract. */
  const setLocation = (patch: Partial<LocationValue>) => setForm((f) => ({ ...f, ...patch }));

  /**
   * Choosing a hub also names the service incharge.
   *
   * The incharge is the field technician who covers the hub, so asking for it
   * separately was asking the same question twice — and the answer was left
   * blank often enough that operators went live with nobody on them. Done here
   * on the choice rather than in an effect on `hub_id`: an effect also fires
   * when an existing operator loads and would overwrite the incharge already
   * saved on the record.
   *
   * A new hub means a new suggestion, and the field stays editable — any member
   * of staff can still be picked.
   */
  const pickHub = (hubId: string) => {
    const suggestion = technicianForHub(Number(hubId) || 0);
    setForm((f) => ({
      ...f,
      hub_id: hubId,
      // Only replaced when there is somebody to replace it with: a hub with no
      // technician mapped must not silently clear a name already chosen.
      service_incharge_id: suggestion ? String(suggestion.id) : f.service_incharge_id,
    }));
  };

  /**
   * Does this employee cover that hub?
   *
   * `hub_ids` is the multi-hub list a field technician can now carry; `hub_id`
   * is their primary one and the only thing older records have. Both are
   * checked, so a technician mapped to three hubs is found from any of them.
   */
  const coversHub = (e: Employee, hubId: number): boolean =>
    hubId > 0 && (!!e.hub_ids?.includes(hubId) || Number(e.hub_id) === hubId);

  /** The field technician to suggest for a hub: the first active one on it. */
  const technicianForHub = (hubId: number): Employee | undefined =>
    staff.find((e) => e.staff_role === "field_technician" && coversHub(e, hubId));

  const staffOptions: ComboOption[] = useMemo(() => {
    const hubId = Number(form.hub_id) || 0;
    // The chosen hub's technicians first — overriding the suggestion is nearly
    // always a swap for one of their colleagues on the same hub, not for
    // somebody three towns away.
    const rank = (e: Employee) =>
      (e.staff_role === "field_technician" && coversHub(e, hubId) ? 0 : 1);
    return [...staff]
      .sort((a, b) => rank(a) - rank(b))
      .map((e) => ({
        value: String(e.id),
        label: e.name,
        hint: e.designation ?? null,
        meta: [e.phone, e.hub_name].filter(Boolean).join(" · ") || null,
      }));
  }, [staff, form.hub_id]);

  /**
   * Documents chosen on the create page, held until the operator exists.
   *
   * Lives here rather than in OperatorDocuments because the upload has to
   * happen after create() returns an id, and the component that collected the
   * files is unmounted by the navigation that follows.
   */
  const [stagedDocs, setStagedDocs] = useState<Record<string, File>>({});

  /**
   * @param asDraft Save what has been typed and stop asking for the rest.
   *
   * A draft is for the operator whose TCCL ID has not come back yet, or whose
   * coordinates need somebody to stand at the door. Only the name is required;
   * everything else is still CHECKED if it was filled in, because a wrong phone
   * number is wrong whether the record is finished or not. Saving normally
   * later is what turns it into an ordinary operator.
   */
  const submitForm = async (e: React.FormEvent, asDraft = false) => {
    e.preventDefault();

    // §1.9 — every one of these is mandatory, unless this is a draft.
    if (!form.name.trim())  { toast.error("Operator name is required"); return; }
    if (!asDraft) {
      if (!form.code.trim())  { toast.error("TCCL ID is required"); return; }
      if (!form.area.trim())  { toast.error("Area is required"); return; }
      if (!form.phone.trim()) { toast.error("Phone is required"); return; }
      if (!form.hub_id)       { toast.error("Hub is required"); return; }
      if (form.latitude === "" || form.longitude === "") {
        toast.error("Latitude and Longitude are required");
        return;
      }
    }
    if (form.phone.trim() && !isValidPhone(form.phone)) { toast.error(PHONE_ERROR); return; }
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

    // The server checks these too. Catching them here saves a round trip and
    // puts the message next to the field the typist is still looking at.
    const aadhaar = form.aadhaar_no.replace(/\D+/g, "");
    if (aadhaar && aadhaar.length !== 12) { toast.error("Aadhaar number must be 12 digits"); return; }
    const pan = form.pan_no.trim().toUpperCase();
    if (pan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) { toast.error("PAN must look like ABCDE1234F"); return; }
    const gstin = form.gstin.trim().toUpperCase();
    if (gstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(gstin)) {
      toast.error("GSTIN must look like 33ABCDE1234F1Z5");
      return;
    }
    if (form.date_of_birth && form.date_of_birth > new Date().toISOString().slice(0, 10)) {
      toast.error("Date of birth cannot be in the future");
      return;
    }
    // Checked here as well as on the server so the message lands next to the
    // field rather than after a round trip.

    const payload = {
      name: form.name.trim(),
      contact_person: form.contact_person.trim(),
      phone: form.phone.trim(),
      email: form.email.trim(),
      code: form.code.trim(),
      area: form.area.trim(),
      hub_id: form.hub_id ? Number(form.hub_id) : 0,
      latitude: lat,
      longitude: lng,
      address: form.address.trim(),
      city: form.city.trim(),
      taluk: form.taluk.trim(),
      district: form.district.trim(),
      state: form.state.trim(),
      pincode: form.pincode.trim(),
      status: (asDraft ? "draft" : form.status) as Operator["status"],
      notes: form.notes.trim(),
      tcoa_id: form.tcoa_id.trim(),
      tic_id: form.tic_id.trim(),
      railwire_id: form.railwire_id.trim(),
      bsnl_id: form.bsnl_id.trim(),
      network_name: form.network_name.trim(),
      aadhaar_no: aadhaar,
      pan_no: pan,
      gstin: form.gstin.trim().toUpperCase(),
      // "" is not a date; null is how the API spells "no date of birth".
      date_of_birth: form.date_of_birth || null,
      blood_group: form.blood_group,
      service_incharge_id: form.service_incharge_id ? Number(form.service_incharge_id) : 0,
      stb_count: toCount(form.stb_count),
      setup_box_count: toCount(form.setup_box_count),
      activated_count: toCount(form.activated_count),
      deactivated_count: toCount(form.deactivated_count),
      // The server sums these into `internet_count` and reads RailWire's share
      // into `railwire_count`, so neither is sent from here.
      internet_breakdown: Object.fromEntries(
        Object.entries(form.internet_breakdown).map(([provider, raw]) => [provider, toCount(raw)]),
      ),
      // Activation and deactivation are deliberately NOT sent. The form asks
      // for the operator's state through Status now, not through two dates
      // nobody had to hand — and the server only writes a field the request
      // carries, so the dates already on existing records stay where they are
      // rather than being blanked by every save from this screen.
      //
      // `line_provider` and `service_date` are left off for the same reason.
      // The Line and service section was removed from this form — the internet
      // breakdown answers "which line" per provider now — and omitting them
      // leaves whatever the client's sheet already put there untouched.
    };

    setSaving(true);
    try {
      if (isEdit && id) {
        await operatorApi.update(id, payload);
        toast.success(asDraft ? "Draft saved" : "Operator updated");
        navigate(`/operators/${id}`, { replace: true });
      } else {
        const res = await operatorApi.create(payload);
        const newId = res.data?.id;
        toast.success(asDraft ? "Draft saved" : "Operator created");

        // The operator is saved either way. A document that fails to upload is
        // reported by name and left for the detail page, rather than being
        // allowed to make a successful create look like a failed one.
        const pending = Object.entries(stagedDocs);
        if (newId && pending.length) {
          const failed: string[] = [];
          for (const [category, file] of pending) {
            try {
              await documentApi.uploadOperatorDoc(newId, category, file);
            } catch {
              failed.push(
                OPERATOR_UPLOAD_SLOTS.find((d) => d.key === category)?.label ?? category,
              );
            }
          }
          if (failed.length) {
            toast.error(
              `Saved, but ${failed.join(" and ")} did not upload. Add ${failed.length > 1 ? "them" : "it"} from the operator's page.`,
            );
          } else {
            toast.success(`${pending.length} document${pending.length > 1 ? "s" : ""} uploaded`);
          }
        }

        navigate(newId ? `/operators/${newId}` : "/operators", { replace: true });
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => submitForm(e, false);

  const leave = () => navigate(isEdit && id ? `/operators/${id}` : "/operators", { replace: true });

  // The icon and the list link show on BOTH create and edit. They used to
  // be create-only, because editing had the dialog's own chrome around it;
  // on a page that just leaves the edit header looking half-built.
  const formPage = (
    <FormPage
      title={isEdit ? "Edit Operator" : "New Operator"}
      description={
        isEdit
          ? "Review the operator record and save only the details that changed."
          : "Add a new operator to the system. Fields marked with * are required."
      }
      backLabel={isEdit ? "Operator" : "Operators"}
      onBack={() => confirmDiscard(leave)}
      className="operator-form-page-surface !rounded-none !border-0 !bg-transparent !shadow-none"
      headerIcon={
        <span className="operator-form-page-icon" aria-hidden="true">
          <UsersRound className="h-6 w-6" />
        </span>
      }
      actions={
        <Button type="button" variant="outline" onClick={() => confirmDiscard(() => navigate("/operators", { replace: true }))}>
          <List className="h-4 w-4" /> View Operators
        </Button>
      }
    >
      <>
        {loading ? (
          <div className="space-y-5">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="grid grid-cols-2 gap-4">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
              </div>
            ))}
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="operator-form-layout">
            <div className="operator-form-main">
            {/* ── Identity ───────────────────────────────────────────────── */}
            <section className="operator-form-section operator-form-section--basic space-y-4">
              <div className="operator-form-section-heading">
                <span className="operator-form-section-icon operator-form-section-icon--blue"><UserRound className="h-5 w-5" /></span>
                <div>
                  <h2>Basic Information</h2>
                  <p>Operator details and contact information</p>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="op-name">Operator name <span className="text-destructive">*</span></Label>
                  <div className="operator-form-input-icon">
                    <UserRound className="h-4 w-4" aria-hidden="true" />
                    <Input id="op-name" className="operator-form-control" value={form.name}
                           placeholder="Enter operator name" onChange={(e) => set("name", e.target.value)} />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="op-code">TCCL ID <span className="text-destructive">*</span></Label>
                  <div className="operator-form-input-icon">
                    <Hash className="h-4 w-4" aria-hidden="true" />
                    <Input id="op-code" className="operator-form-control" value={form.code}
                           onChange={(e) => set("code", e.target.value)} placeholder="Enter TCCL ID" />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Their ID on your own network. Must be unique.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="op-contact">Contact person</Label>
                  <div className="operator-form-input-icon">
                    <UserRound className="h-4 w-4" aria-hidden="true" />
                    <Input id="op-contact" className="operator-form-control" value={form.contact_person}
                           placeholder="Enter contact person name" onChange={(e) => set("contact_person", e.target.value)} />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="op-phone">Phone <span className="text-destructive">*</span></Label>
                  <div className="operator-form-input-icon">
                    <Phone className="h-4 w-4" aria-hidden="true" />
                    <PhoneField id="op-phone" className="operator-form-control" value={form.phone}
                                placeholder="Enter phone number" onChange={(v) => set("phone", v)} />
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="op-email">Email</Label>
                  <div className="operator-form-input-icon">
                    <Mail className="h-4 w-4" aria-hidden="true" />
                    <Input id="op-email" className="operator-form-control" type="email" value={form.email}
                           placeholder="Enter email address" onChange={(e) => set("email", e.target.value)} />
                  </div>
                </div>
              </div>
            </section>

            {/* ── Network IDs ────────────────────────────────────────────── */}
            <section className="operator-form-section operator-form-section--network space-y-4">
              <div className="operator-form-section-heading">
                <span className="operator-form-section-icon operator-form-section-icon--violet"><Network className="h-5 w-5" /></span>
                <div>
                  <h2>Network IDs</h2>
                  <p>The same operator can carry multiple network IDs.</p>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="op-tcoa">TCOA ID</Label>
                  <Input id="op-tcoa" className="operator-form-control" value={form.tcoa_id} onChange={(e) => set("tcoa_id", e.target.value)}
                         placeholder="RPT6197" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="op-tic">TIC ID</Label>
                  <Input id="op-tic" className="operator-form-control" value={form.tic_id} onChange={(e) => set("tic_id", e.target.value)}
                         placeholder="ticrptn6338" />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="op-railwire">RailWire ID</Label>
                  <Input id="op-railwire" className="operator-form-control" value={form.railwire_id}
                         onChange={(e) => set("railwire_id", e.target.value)} placeholder="3172435431" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="op-bsnl">BSNL ID</Label>
                  <Input id="op-bsnl" className="operator-form-control" value={form.bsnl_id} onChange={(e) => set("bsnl_id", e.target.value)} />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="op-network">Network name</Label>
                <Input id="op-network" className="operator-form-control" value={form.network_name}
                       onChange={(e) => set("network_name", e.target.value)}
                       placeholder="The operator's own trading name" />
              </div>
            </section>

            {/* ── KYC ────────────────────────────────────────────────────── */}
            <section className="operator-form-section operator-form-section--kyc space-y-4">
              <div className="operator-form-section-heading">
                <span className="operator-form-section-icon operator-form-section-icon--indigo"><ShieldCheck className="h-5 w-5" /></span>
                <div>
                  <h2>KYC Information</h2>
                  <p>Identity details used for records and tax invoices.</p>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="op-aadhaar">Aadhaar number</Label>
                  <Input id="op-aadhaar" className="operator-form-control" value={form.aadhaar_no} inputMode="numeric" maxLength={14}
                         onChange={(e) => set("aadhaar_no", e.target.value)} placeholder="963268619176" />
                  <p className="text-xs text-muted-foreground">
                    Shown masked in the list and in exports.
                  </p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="op-pan">PAN</Label>
                  <Input id="op-pan" className="operator-form-control" value={form.pan_no} maxLength={10}
                         onChange={(e) => set("pan_no", e.target.value.toUpperCase())}
                         placeholder="BGAPA4189H" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="op-gstin">GSTIN</Label>
                  <Input id="op-gstin" className="operator-form-control" value={form.gstin} maxLength={15}
                         onChange={(e) => set("gstin", e.target.value.toUpperCase())}
                         placeholder="33ABCDE1234F1Z5" />
                  <p className="text-xs text-muted-foreground">
                    {/* Blank is a real answer, not a missing one — and the first
                        two digits are the state, which is what decides whether a
                        tax invoice shows CGST + SGST or IGST. */}
                    Leave blank if they are unregistered. Printed on their tax invoice.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="op-dob">Date of birth</Label>
                  {/* The only input on this form that was missing
                      `operator-form-control`, so it alone kept the grey field
                      fill while every box around it was white. Sized like the
                      blood group beside it: a date is ten characters and was
                      being stretched across the whole column to hold them. */}
                  <Input id="op-dob" type="date" className="operator-form-control w-48"
                         value={form.date_of_birth}
                         max={new Date().toISOString().slice(0, 10)}
                         onChange={(e) => set("date_of_birth", e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label>Blood group</Label>
                  {/* "none" rather than "", which Radix reserves for the placeholder. */}
                  <Select value={form.blood_group || "none"}
                          onValueChange={(v) => set("blood_group", v === "none" ? "" : v)}>
                    <SelectTrigger className="w-48"><SelectValue placeholder="Not recorded" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Not recorded</SelectItem>
                      {BLOOD_GROUPS.map((g) => <SelectItem key={g} value={g}>{g}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </section>

            {/* ── Location and service ──────────────────────────────────── */}
            <section className="operator-form-section operator-form-section--location space-y-4">
              <div className="operator-form-section-heading">
                <span className="operator-form-section-icon operator-form-section-icon--purple"><MapPin className="h-5 w-5" /></span>
                <div>
                  <h2>Location Details</h2>
                  <p>Area, taluk, hub and full service location.</p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="op-area">Area <span className="text-destructive">*</span></Label>
                  <div className="operator-form-input-icon">
                    <Map className="h-4 w-4" aria-hidden="true" />
                    <Input id="op-area" className="operator-form-control" value={form.area}
                           onChange={(e) => set("area", e.target.value)} placeholder="Select or enter area" />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="op-taluk">Taluk</Label>
                  <div className="operator-form-input-icon">
                    <Map className="h-4 w-4" aria-hidden="true" />
                    <Input id="op-taluk" className="operator-form-control" value={form.taluk}
                           onChange={(e) => set("taluk", e.target.value)} placeholder="Enter taluk" />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label>Hub <span className="text-destructive">*</span></Label>
                  <SearchableSelect
                    className="operator-form-select"
                    value={form.hub_id}
                    onValueChange={pickHub}
                    options={hubs.map((h) => ({
                      value: String(h.id),
                      label: `${h.name} · ${h.area} (${h.radius_km} km)`,
                      keywords: h.hub_code,
                    }))}
                    placeholder="Select hub"
                    searchPlaceholder="Hub name, area or code…"
                    emptyText={hubs.length === 0 ? "No active hubs — create one first" : "No hub matches that"}
                  />
                </div>
              </div>

              <LocationFields value={form} onChange={setLocation} idPrefix="op" bare />

              <div className="space-y-1.5 border-t pt-4">
                {/* "Field Technician" — the role's actual name, and the one
                    the operator's detail page already prints for this same
                    person. The form was the last place still calling them a
                    service incharge, which read as a second, different job. */}
                <Label htmlFor="op-incharge">Field Technician</Label>
                <RecordCombobox
                  id="op-incharge"
                  className="operator-form-select"
                  value={form.service_incharge_id}
                  onChange={(v) => set("service_incharge_id", v)}
                  options={staffOptions}
                  placeholder="Nobody assigned"
                  searchPlaceholder="Search staff…"
                  emptyText="No staff match"
                />
                <p className="text-xs text-muted-foreground">
                  Suggested from the selected hub's technician. Change it if another person covers this operator.
                </p>
              </div>
            </section>

            {/* ── Network size ─────────────────────────────────────────────
                The "Line and service" section that used to follow this one is
                gone. Its Internet line was a single provider per operator, which
                the per-provider counts below say better and say with a number;
                `line_provider` and `service_date` are left on the record rather
                than blanked, the same way pon_amount was. */}
            <section className="operator-form-section operator-form-section--size space-y-4">
              <div className="operator-form-section-heading">
                <span className="operator-form-section-icon operator-form-section-icon--cyan"><Building2 className="h-5 w-5" /></span>
                <div>
                  <h2>Network Size</h2>
                  <p>Connection and equipment counts under this operator.</p>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="op-stb">STB count</Label>
                  <Input id="op-stb" className="operator-form-control" type="number" min={0} value={form.stb_count}
                         onChange={(e) => set("stb_count", e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="op-setup-box">Setup box count</Label>
                  <Input id="op-setup-box" className="operator-form-control" type="number" min={0} value={form.setup_box_count}
                         onChange={(e) => set("setup_box_count", e.target.value)} />
                </div>
              </div>

              <div className="space-y-1.5 pt-1">
                <Label>Internet connections</Label>
                <p className="text-xs text-muted-foreground">
                  Counted per provider. The total is the sum — it is not typed, so
                  the two figures cannot disagree. Adding a provider adds a field
                  here for every operator.
                </p>
                <OperatorInternetCounts
                  value={form.internet_breakdown}
                  onChange={setBreakdown}
                  disabled={saving}
                />
              </div>

              {/* Sits with the internet figures because that is what it counts.
                  These are NUMBERS, not the Status switch below and not the
                  activation/deactivation DATES — the detail page used to print
                  those dates here under these two names, which read as counts
                  beside the total. Typed, not derived: the breakdown knows how
                  many lines an operator carries, not how many are running. */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                <div className="space-y-1.5">
                  <Label htmlFor="op-activated">Activated</Label>
                  <Input id="op-activated" className="operator-form-control" type="number" min={0} value={form.activated_count}
                         onChange={(e) => set("activated_count", e.target.value)} />
                  <p className="text-xs text-muted-foreground">
                    How many connections are live.
                  </p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="op-deactivated">Deactivated</Label>
                  <Input id="op-deactivated" className="operator-form-control" type="number" min={0} value={form.deactivated_count}
                         onChange={(e) => set("deactivated_count", e.target.value)} />
                  <p className="text-xs text-muted-foreground">
                    How many have been switched off.
                  </p>
                </div>
              </div>
            </section>

            {/* ── Status ─────────────────────────────────────────────────── */}
            <section className="operator-form-section operator-form-section--status space-y-4">
              <div className="operator-form-section-heading">
                <span className="operator-form-section-icon operator-form-section-icon--green"><CheckCircle2 className="h-5 w-5" /></span>
                <div>
                  <h2>Status</h2>
                  <p>Whether this operator is currently live.</p>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label>Status</Label>
                  <Select value={form.status} onValueChange={(v) => set("status", v)}>
                    <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {/* The sheet writes these LIVE / OUT. */}
                      <SelectItem value="active">Active (Live)</SelectItem>
                      <SelectItem value="inactive">Inactive (Out)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </section>
            </div>

            {/* ── Documents (§1.8) ───────────────────────────────────────────
                A document is an `attachments` row pointing at an operator id,
                so on create there is nothing to attach to yet. The slots stage
                the files instead and handleSubmit posts them the moment the id
                exists — taking an operator on and filing their papers is one
                job, and it should not need two visits to finish. */}
            <aside className="operator-form-aside">
              <section className="operator-form-aside-card">
                <div className="operator-form-aside-heading">
                  <span className="operator-form-aside-icon operator-form-aside-icon--violet"><FileText className="h-5 w-5" /></span>
                  <div>
                    <h2>Documents <span>(Optional)</span></h2>
                    <p>Upload KYC or operator documents.</p>
                  </div>
                </div>
                <OperatorDocuments
                  operatorId={isEdit && id ? Number(id) : null}
                  staged={stagedDocs}
                  onStagedChange={setStagedDocs}
                />
              </section>
            </aside>

            {/* Sits at the end of the form, not floating over it. Save as draft
                is a submit of the same form through the same handler, so the
                fields it does keep are validated identically — it lifts the
                requirement, not the checking. */}
            <div className="operator-form-actions">
              <Button type="button" variant="outline" disabled={saving}
                      onClick={() => confirmDiscard(leave)}>
                Cancel
              </Button>
            {/*
                * Save as Draft, only while there is still a draft to save.
                *
                * A draft is the half-finished state a record starts in — no
                * code allocated yet, no hub decided. Finishing it is a
                * one-way step, and once taken the button is offering to undo
                * something the record has already passed: re-drafting a live
                * operator would pull it back off the coverage map and out of
                * the lists that count it, from a button sitting next to Save.
                *
                * So it shows on a NEW record and on one still in draft, and
                * not once the record is finished.
                */}
              {(!isEdit || wasDraft) && (
                <Button type="button" variant="outline" disabled={saving}
                        onClick={(e) => void submitForm(e, true)}>
                  <FileText className="h-4 w-4" /> Save as Draft
                </Button>
              )}
              <Button type="submit" disabled={saving}>
                {saving
                  ? <><Loader2 className="h-4 w-4 animate-spin mr-1" /> Saving…</>
                  : <><Save className="h-4 w-4" /> {isEdit ? "Save Changes" : "Save Operator"}</>}
              </Button>
            </div>
          </form>
        )}
      </>
    </FormPage>
  );

  // Create and edit are both pages. Editing used to open a dialog over the
  // list, so the same form looked like two different features depending on how
  // you arrived; the route is now the single answer either way.
  return formPage;
}
