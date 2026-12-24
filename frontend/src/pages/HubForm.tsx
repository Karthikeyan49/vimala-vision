import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Activity,
  ArrowLeft,
  Building2,
  CalendarDays,
  ChevronRight,
  ClipboardList,
  ExternalLink,
  FilePenLine,
  Home,
  Loader2,
  LocateFixed,
  Map,
  MapPin,
  NotebookPen,
  Package,
  Phone,
  ShieldCheck,
  UserRound,
  UsersRound,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PhoneField } from "@/components/PhoneField";
import { PHONE_ERROR, isValidPhone } from "@/lib/phone";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { RecordCombobox, type ComboOption } from "@/components/RecordCombobox";
import { useDiscardConfirm, useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { DROPDOWN_KEYS } from "@/lib/api/mptv/dropdowns";
import { employeeApi } from "@/lib/api/mptv/employees";
import { hubApi } from "@/lib/api/mptv/hubs";
import { CreatableCombobox } from "@/components/ui/creatable-combobox";
import { MapLinkField } from "@/components/MapLinkField";
import { formatCoord } from "@/lib/geo";
import type { Employee } from "@/types/mptv/employees";
import type { Hub } from "@/types/mptv/hubs";
import "./HubForm.css";

/**
 * Hub create / edit — a page, not a dialog.
 *
 * This was a popup carrying twenty-two fields across five sections, which is a
 * record by any measure: it scrolled inside a page that also scrolled, it had no
 * address of its own, and a mis-click outside it (or Back) lost everything typed.
 * `FormPage` is what every other record in the app opens into, so a hub now
 * behaves like a customer, an operator and a purchase request.
 *
 * The fields and the payload are unchanged — this is the same hub sheet
 * (migration 126) in a shape that fits it.
 */

const EMPTY = {
  name: "",
  area: "",
  latitude: "",
  longitude: "",
  radius_km: "20",
  status: "active",
  notes: "",
  // ── hub sheet fields (migration 126) ──────────────────────────────────────
  address: "",
  taluk: "",
  district: "",
  state: "Tamil Nadu",
  technician_id: "",
  // The premises
  eb_service_number: "",
  phone: "",
  rent_amount: "",
  rent_due_day: "",
  landlord_name: "",
  landlord_phone: "",
  other_materials: "",
};

type HubFormValues = typeof EMPTY;

/**
 * The days a rent can fall on, and the "not set" a picker needs to show one.
 *
 * 1-31, where the customer's billing day stops at 28: a tenancy falls on the
 * day that was agreed, and a hub whose rent is due on the 30th is not ours to
 * refuse. A month without that day is the landlord's arrangement, as it was on
 * paper.
 */
const RENT_DAYS = Array.from({ length: 31 }, (_, i) => String(i + 1));
/** Radix allows no empty SelectItem value, so "unset" needs a spelling. */
const NO_RENT_DAY = "none";

/** A hub row into the shape the form edits. Kept beside EMPTY so the two cannot drift. */
function toForm(item: Hub): HubFormValues {
  return {
    name: item.name ?? "",
    area: item.area ?? "",
    latitude: String(item.latitude ?? ""),
    longitude: String(item.longitude ?? ""),
    radius_km: String(item.radius_km ?? "20"),
    status: item.status ?? "active",
    notes: item.notes ?? "",
    address: item.address ?? "",
    taluk: item.taluk ?? "",
    district: item.district ?? "",
    state: item.state ?? "Tamil Nadu",
    // 0 means unassigned on the wire; the form spells that as an empty picker.
    technician_id: item.technician_id ? String(item.technician_id) : "",
    eb_service_number: item.eb_service_number ?? "",
    phone: item.phone ?? "",
    rent_amount: String(item.rent_amount ?? 0),
    rent_due_day: item.rent_due_day ? String(item.rent_due_day) : "",
    landlord_name: item.landlord_name ?? "",
    landlord_phone: item.landlord_phone ?? "",
    other_materials: item.other_materials ?? "",
  };
}

function SectionHeading({ icon: Icon, title, description }: {
  icon: LucideIcon;
  title: string;
  description: string;
}) {
  return (
    <div className="hub-form-section-heading">
      <span className="hub-form-section-icon" aria-hidden="true"><Icon /></span>
      <div>
        <h2>{title}</h2>
        <p>{description}</p>
      </div>
    </div>
  );
}

function FieldLabel({ htmlFor, children, required = false }: {
  htmlFor?: string;
  children: React.ReactNode;
  required?: boolean;
}) {
  return (
    <Label htmlFor={htmlFor} className="hub-form-label">
      {children}{required && <span aria-hidden="true"> *</span>}
    </Label>
  );
}

function IconControl({ icon: Icon, children, className = "" }: {
  icon: LucideIcon;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`hub-form-control-shell ${className}`}>
      <Icon aria-hidden="true" />
      {children}
    </div>
  );
}

function HubMapPreview({ latitude, longitude, name }: {
  latitude: string;
  longitude: string;
  name: string;
}) {
  const lat = Number(latitude);
  const lng = Number(longitude);
  const hasPoint = latitude.trim() !== "" && longitude.trim() !== ""
    && Number.isFinite(lat) && Number.isFinite(lng)
    && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
  const centreLat = hasPoint ? lat : 12.9249;
  const centreLng = hasPoint ? lng : 79.3208;
  const latPad = 0.105;
  const lngPad = 0.145;
  const bbox = [
    centreLng - lngPad,
    centreLat - latPad,
    centreLng + lngPad,
    centreLat + latPad,
  ].join(",");
  const src = `https://www.openstreetmap.org/export/embed.html?bbox=${encodeURIComponent(bbox)}&layer=mapnik${hasPoint ? `&marker=${encodeURIComponent(`${lat},${lng}`)}` : ""}`;

  return (
    <div className="hub-form-map">
      <iframe src={src} title="Area location map preview" loading="lazy" />
      <div className="hub-form-map-label">
        <strong>{hasPoint ? (name.trim() || "Area location") : "Location preview"}</strong>
        <span>{hasPoint ? `${formatCoord(lat)}, ${formatCoord(lng)}` : "Add coordinates to place the area"}</span>
      </div>
    </div>
  );
}

function HubFormInner({ item, onSuccess, onCancel }: {
  item?: Hub | null;
  onSuccess: () => void;
  onCancel: () => void;
}) {
  const [form, setForm]   = useState<HubFormValues>(item ? toForm(item) : EMPTY);
  /**
   * The form as last loaded or saved.
   *
   * Compared against, rather than a boolean flipped on every keystroke: typing a
   * value and typing it back out again correctly leaves the form clean, and a
   * successful save resets the baseline instead of needing to be remembered.
   */
  const [saved, setSaved] = useState<HubFormValues>(item ? toForm(item) : EMPTY);
  const [staff, setStaff] = useState<Employee[]>([]);
  const [saving, setSaving] = useState(false);

  /*
   * Asked of the API as Field Technicians, rather than fetched whole and
   * narrowed here.
   *
   * Who is eligible is a role question, and the role filter this endpoint
   * already takes is the thing that answers it — a client-side filter over a
   * list that could arrive capped is one page of staff away from being wrong.
   * The filter below stays as a second gate on whatever comes back.
   */
  useEffect(() => {
    employeeApi.list({ status: "active", staff_role: "field_technician", per_page: "all" })
      .then((res) => setStaff(res.data ?? []))
      .catch(() => undefined);
  }, []);

  /*
   * Field Technicians only.
   *
   * The field is called Field Technician and it decides who covers the hub —
   * which is a technician's job and nobody else's. It listed every active
   * member of staff, so an accounts manager could be set as the cover for a
   * hub and nothing would say otherwise until a ticket needed assigning.
   */
  const staffOptions: ComboOption[] = useMemo(
    () => staff
      .filter((e) => e.staff_role === "field_technician")
      .map((e) => ({
        value: String(e.id),
        label: e.name,
        hint: e.designation ?? null,
        meta: [e.phone, e.hub_name].filter(Boolean).join(" · ") || null,
      })),
    [staff],
  );

  /** Opens whatever is in the two coordinate boxes, so the pasted link and the
   *  saved position can be checked against each other rather than trusted. */
  const mapHref = (() => {
    const lat = Number(form.latitude);
    const lng = Number(form.longitude);
    if (!form.latitude.trim() || !form.longitude.trim()) return "";
    if (Number.isNaN(lat) || Number.isNaN(lng)) return "";
    return `https://www.google.com/maps?q=${lat},${lng}`;
  })();

  // `!saving` so the guard does not challenge the navigation that a successful
  // save is in the middle of performing.
  const dirty = !saving && JSON.stringify(form) !== JSON.stringify(saved);
  useUnsavedChanges(dirty, "hub-form");
  const confirmDiscard = useDiscardConfirm();

  const set = (k: keyof HubFormValues, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim())  { toast.error("Area name is required"); return; }
    if (!form.area.trim())  { toast.error("Area is required"); return; }
    // Optional here — but if one is typed it has to be a number that dials.
    if (form.phone && !isValidPhone(form.phone)) { toast.error(PHONE_ERROR); return; }
    if (form.landlord_phone && !isValidPhone(form.landlord_phone)) { toast.error("Landlord phone: " + PHONE_ERROR); return; }
    if (form.latitude === "" || form.longitude === "") {
      toast.error("Latitude and Longitude are required");
      return;
    }
    const lat = Number(form.latitude);
    const lng = Number(form.longitude);
    if (Number.isNaN(lat) || lat < -90 || lat > 90)   { toast.error("Latitude must be between -90 and 90"); return; }
    if (Number.isNaN(lng) || lng < -180 || lng > 180) { toast.error("Longitude must be between -180 and 180"); return; }
    const radius = Number(form.radius_km);
    if (Number.isNaN(radius) || radius <= 0) { toast.error("Coverage radius must be greater than 0"); return; }
    // The picker cannot produce a bad day. A hub saved before it existed can,
    // and the form is where that gets caught rather than the server.
    if (form.rent_due_day !== "") {
      const day = Number(form.rent_due_day);
      if (!Number.isInteger(day) || day < 1 || day > 31) {
        toast.error("Rent due on must be a day between 1 and 31");
        return;
      }
    }

    const payload = {
      name: form.name.trim(),
      area: form.area.trim(),
      latitude: lat,
      longitude: lng,
      radius_km: radius,
      status: form.status as Hub["status"],
      notes: form.notes.trim(),
      address: form.address.trim(),
      taluk: form.taluk.trim(),
      district: form.district.trim(),
      state: form.state.trim(),
      technician_id: form.technician_id ? Number(form.technician_id) : 0,
      eb_service_number: form.eb_service_number.trim(),
      phone: form.phone.trim(),
      rent_amount: form.rent_amount === "" ? 0 : Number(form.rent_amount),
      // 0 spells "not set", which is what an empty box means here.
      rent_due_day: form.rent_due_day === "" ? 0 : Number(form.rent_due_day),
      landlord_name: form.landlord_name.trim(),
      landlord_phone: form.landlord_phone.trim(),
      other_materials: form.other_materials.trim(),
    };

    setSaving(true);
    try {
      if (item) { await hubApi.update(item.id, payload); toast.success("Area updated"); }
      else      { await hubApi.create(payload);           toast.success("Area created"); }
      // Settle the baseline before navigating, or the unsaved-changes guard
      // stops the very navigation that a successful save asked for.
      setSaved(form);
      onSuccess();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className={`hub-form ${item ? "hub-form--editing" : ""}`}>
      <div className="hub-form-main">
        <section className="hub-form-section hub-form-section--basic">
          <div className="hub-form-section-topline">
            <SectionHeading icon={ClipboardList} title="Basic Information" description="Core details about this area." />
          </div>
          <div className="hub-form-fields hub-form-fields--two">
            <div className="hub-form-field">
              <FieldLabel htmlFor="hub-name" required>Area name</FieldLabel>
              <IconControl icon={Building2}>
                <Input id="hub-name" value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Ranipet" />
              </IconControl>
            </div>
            <div className="hub-form-field">
              <FieldLabel htmlFor="hub-area" required>Locality</FieldLabel>
              <IconControl icon={MapPin}>
                <Input id="hub-area" value={form.area} onChange={(e) => set("area", e.target.value)} placeholder="e.g. Ranipet Town" />
              </IconControl>
            </div>
            <div className="hub-form-field">
              <FieldLabel>Taluk</FieldLabel>
              <IconControl icon={Map} className="hub-form-control-shell--select">
                <CreatableCombobox optionsKey={DROPDOWN_KEYS.taluk} value={form.taluk}
                  onChange={(v) => set("taluk", v)} placeholder="Select or add a taluk…" />
              </IconControl>
            </div>
            <div className="hub-form-field">
              <FieldLabel>District</FieldLabel>
              <IconControl icon={Building2} className="hub-form-control-shell--select">
                <CreatableCombobox optionsKey={DROPDOWN_KEYS.district} value={form.district}
                  onChange={(v) => set("district", v)} placeholder="Select or add a district…" />
              </IconControl>
            </div>
            <div className="hub-form-field">
              <FieldLabel>State</FieldLabel>
              <IconControl icon={Building2} className="hub-form-control-shell--select">
                <CreatableCombobox optionsKey={DROPDOWN_KEYS.state} value={form.state}
                  onChange={(v) => set("state", v)} placeholder="Select or add a state…" />
              </IconControl>
            </div>
          </div>
        </section>

        <section className="hub-form-section hub-form-section--inline">
          <SectionHeading icon={NotebookPen} title="Address" description="Full address or landmark for this area." />
          <div className="hub-form-field hub-form-field--counted">
            <IconControl icon={MapPin} className="hub-form-control-shell--textarea">
              <Textarea id="hub-address" rows={2} maxLength={250} value={form.address}
                onChange={(e) => set("address", e.target.value)} placeholder="Door no., street, landmark, city, etc." />
            </IconControl>
            <span>{form.address.length}/250</span>
          </div>
        </section>

        <section className="hub-form-section hub-form-section--inline">
          <SectionHeading icon={UsersRound} title="People & Assignment" description="The Field Technician who covers this area." />
          <div className="hub-form-fields hub-form-fields--two">
            <div className="hub-form-field">
              <FieldLabel htmlFor="hub-technician">Technician</FieldLabel>
              <IconControl icon={UserRound} className="hub-form-control-shell--select">
                <RecordCombobox id="hub-technician" value={form.technician_id}
                  onChange={(v) => set("technician_id", v)} options={staffOptions}
                  placeholder="Not assigned" searchPlaceholder="Search technicians…"
                  emptyText="No Field Technician matches" />
              </IconControl>
            </div>
          </div>
        </section>

        <section className="hub-form-section hub-form-section--premises">
          <SectionHeading icon={Building2} title="Premises" description="Building and contact details." />
          <div className="hub-form-premises-grid">
            <div className="hub-form-field">
              <FieldLabel htmlFor="hub-eb">EB service number</FieldLabel>
              <IconControl icon={Zap}>
                <Input id="hub-eb" value={form.eb_service_number}
                  onChange={(e) => set("eb_service_number", e.target.value)} placeholder="e.g. 1234567890" />
              </IconControl>
            </div>
            <div className="hub-form-field">
              <FieldLabel htmlFor="hub-landlord">Landlord</FieldLabel>
              <IconControl icon={UserRound}>
                <Input id="hub-landlord" value={form.landlord_name}
                  onChange={(e) => set("landlord_name", e.target.value)} placeholder="e.g. Karthik" />
              </IconControl>
            </div>
            <div className="hub-form-field">
              <FieldLabel htmlFor="hub-phone">Area phone</FieldLabel>
              <IconControl icon={Phone}>
                <PhoneField id="hub-phone" value={form.phone} onChange={(v) => set("phone", v)} placeholder="e.g. 04172 123456" />
              </IconControl>
            </div>
            <div className="hub-form-field">
              <FieldLabel htmlFor="hub-landlord-phone">Landlord phone</FieldLabel>
              <IconControl icon={Phone}>
                <PhoneField id="hub-landlord-phone" value={form.landlord_phone}
                  onChange={(v) => set("landlord_phone", v)} placeholder="e.g. 9876543210" />
              </IconControl>
            </div>
            <div className="hub-form-field">
              <FieldLabel htmlFor="hub-rent">Monthly rent (₹)</FieldLabel>
              <IconControl icon={Activity}>
                <Input id="hub-rent" type="number" min={0} step="0.01" value={form.rent_amount}
                  onChange={(e) => set("rent_amount", e.target.value)} placeholder="e.g. 5000" />
              </IconControl>
            </div>
            <div className="hub-form-field hub-form-field--materials">
              <FieldLabel htmlFor="hub-materials">Other materials</FieldLabel>
              <IconControl icon={Package} className="hub-form-control-shell--textarea">
                <Textarea id="hub-materials" rows={3} maxLength={250} value={form.other_materials}
                  onChange={(e) => set("other_materials", e.target.value)}
                  placeholder="Ladders, drums, spare connections, etc." />
              </IconControl>
              <span className="hub-form-char-count">{form.other_materials.length}/250</span>
            </div>
            <div className="hub-form-field">
              <FieldLabel htmlFor="hub-rent-day">Rent due on</FieldLabel>
              <IconControl icon={CalendarDays} className="hub-form-control-shell--select">
                {/* A day of the month, picked from the days there are. The
                    number box took 45 and 300 and said nothing — the server
                    refused them, by which point the rest of the form had been
                    typed. Same control as the customer's billing day. */}
                <Select
                  value={form.rent_due_day === "" ? NO_RENT_DAY : form.rent_due_day}
                  onValueChange={(v) => set("rent_due_day", v === NO_RENT_DAY ? "" : v)}
                >
                  <SelectTrigger id="hub-rent-day"><SelectValue placeholder="Day of the month" /></SelectTrigger>
                  <SelectContent className="max-h-72">
                    <SelectItem value={NO_RENT_DAY}>Not set</SelectItem>
                    {RENT_DAYS.map((d) => <SelectItem key={d} value={d}>{d}</SelectItem>)}
                  </SelectContent>
                </Select>
              </IconControl>
            </div>
          </div>
        </section>

        <section className="hub-form-section hub-form-section--coverage">
          <SectionHeading icon={LocateFixed} title="Coverage" description="Location and service radius." />
          <div className="hub-form-location-link">
            <MapLinkField id="hub-maplink" label="Location link"
              onResolved={(lat, lng) => setForm((current) => ({
                ...current, latitude: formatCoord(lat), longitude: formatCoord(lng),
              }))}
              hint="Paste a Maps link to fill the coordinates automatically." />
          </div>
          <div className="hub-form-coverage-fields">
            <div className="hub-form-field">
              <FieldLabel htmlFor="hub-lat" required>Latitude</FieldLabel>
              <IconControl icon={LocateFixed}>
                <Input id="hub-lat" value={form.latitude} onChange={(e) => set("latitude", e.target.value)}
                  placeholder="12.9249" inputMode="decimal" />
              </IconControl>
            </div>
            <div className="hub-form-field">
              <FieldLabel htmlFor="hub-lng" required>Longitude</FieldLabel>
              <IconControl icon={LocateFixed}>
                <Input id="hub-lng" value={form.longitude} onChange={(e) => set("longitude", e.target.value)}
                  placeholder="79.3208" inputMode="decimal" />
              </IconControl>
            </div>
            <div className="hub-form-field">
              <FieldLabel htmlFor="hub-radius" required>Coverage radius (km)</FieldLabel>
              <IconControl icon={Activity}>
                <Input id="hub-radius" type="number" min="0.1" step="0.1" value={form.radius_km}
                  onChange={(e) => set("radius_km", e.target.value)} />
              </IconControl>
            </div>
            <div className="hub-form-field">
              <FieldLabel>Status</FieldLabel>
              <IconControl icon={Activity} className="hub-form-control-shell--select">
                <Select value={form.status} onValueChange={(v) => set("status", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="active">Active</SelectItem>
                    <SelectItem value="inactive">Inactive</SelectItem>
                  </SelectContent>
                </Select>
              </IconControl>
            </div>
          </div>
          {mapHref && (
            <a href={mapHref} target="_blank" rel="noreferrer noopener" className="hub-form-map-link">
              <ExternalLink /> Open these coordinates in Maps
            </a>
          )}
          {item && <p className="hub-form-coverage-hint">Changing the radius affects suggestions for new assignments only.</p>}
        </section>

        <section className="hub-form-section hub-form-section--inline hub-form-section--notes">
          <SectionHeading icon={FilePenLine} title="Notes" description="Additional information." />
          <div className="hub-form-field hub-form-field--counted">
            <IconControl icon={NotebookPen} className="hub-form-control-shell--textarea">
              <Textarea id="hub-notes" rows={2} maxLength={500} value={form.notes}
                onChange={(e) => set("notes", e.target.value)} placeholder="Any additional notes about this area…" />
            </IconControl>
            <span>{form.notes.length}/500</span>
          </div>
        </section>

        {item && (
          <p className="hub-form-edit-note"><ShieldCheck /> Customers and technicians already mapped to this area stay assigned.</p>
        )}
      </div>

      <aside className="hub-form-aside">
        <section className="hub-form-aside-card">
          <div className="hub-form-aside-heading">
            <span className="hub-form-aside-icon"><MapPin /></span>
            <div><h2>Area Location</h2><p>Select a location to see it on the map.</p></div>
          </div>
          <HubMapPreview latitude={form.latitude} longitude={form.longitude} name={form.name} />
        </section>
      </aside>

      <div className="hub-form-actions">
        <Button type="button" variant="outline" onClick={() => confirmDiscard(onCancel)} disabled={saving}>Cancel</Button>
        <Button type="submit" disabled={saving}>
          {saving ? <><Loader2 className="animate-spin" /> Saving…</> : <><FilePenLine /> {item ? "Save Changes" : "Create Area"}</>}
        </Button>
      </div>
    </form>
  );
}

/**
 * Editing a hub, in place.
 *
 * The same `HubFormInner` the page uses — one form, two frames. Creating still
 * goes to /hubs/new: a new hub is a task with nothing behind it worth keeping,
 * and a correction is an interruption that should give the list back.
 */

export default function HubFormPage() {
  const { id }   = useParams();
  const navigate = useNavigate();
  const isEdit   = !!id;
  const confirmDiscard = useDiscardConfirm();

  const [item, setItem]       = useState<Hub | null>(null);
  const [loading, setLoading] = useState(isEdit);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    hubApi.get(id)
      .then((res) => setItem(res.data))
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : "Could not load that area");
        navigate("/areas", { replace: true });
      })
      .finally(() => setLoading(false));
  }, [id, navigate]);

  const back = () => navigate(isEdit && id ? `/areas/${id}` : "/areas", { replace: true });

  const form = loading ? (
    <div className="hub-form-loading" aria-label="Loading area form">
      {Array.from({ length: 7 }).map((_, i) => <Skeleton key={i} className="h-28 w-full" />)}
    </div>
  ) : (
    <HubFormInner key={item?.id ?? "new"} item={item} onSuccess={back} onCancel={back} />
  );

  // Create and edit are both pages. Editing used to open a dialog over the
  // list, so the same form looked like two different features depending on how
  // you arrived; the route is now the single answer either way.
  return (
    <div className="hub-form-page">
      <nav className="hub-form-breadcrumb" aria-label="Breadcrumb">
        <button type="button" onClick={() => confirmDiscard(() => navigate("/", { replace: true }))} aria-label="Dashboard"><Home /></button>
        <ChevronRight aria-hidden="true" />
        <button type="button" onClick={() => confirmDiscard(() => navigate("/areas", { replace: true }))}>Areas</button>
        <ChevronRight aria-hidden="true" />
        <span>{isEdit ? "Edit Area" : "New Area"}</span>
      </nav>
      <header className="hub-form-page-header">
        <div className="hub-form-title-wrap">
          <span className="hub-form-page-icon" aria-hidden="true"><Building2 /></span>
          <div>
            <h1>{isEdit ? "Edit Area" : "New Area"}</h1>
            <p>
              {isEdit
                ? "Changes apply everywhere this area appears."
                : "Add a new area to the system. It will be available immediately after saving."}
            </p>
          </div>
        </div>
        <Button type="button" variant="outline" onClick={() => confirmDiscard(() => navigate("/areas", { replace: true }))}>
          <ArrowLeft /> Back to Areas
        </Button>
      </header>
      {form}
    </div>
  );
}
