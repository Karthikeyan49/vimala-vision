import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { AlertTriangle, Camera, CheckCircle2, Flag, MapPin, MapPinned, Navigation, Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { FormDialog } from "@/components/erp/FormDialog";
import { SchoolSelect } from "@/components/erp/Pickers";
import { ChoiceChips, NumberStepper, SegmentedControl } from "@/components/forms";
import {
  Avatar, BigButton, Block, BlockFacts, Empty, HeroAvatar, HeroBar, HeroStats, List, Loading, Pill, Row,
} from "@/components/mobile/Mobile";
import { Field } from "@/components/raymond/Field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { filesApi, preparePhoto } from "@/lib/api/files";
import { addDaysIso, formatTime, todayIso } from "@/lib/format";
import { FOLLOWUP_DAYS, km, LeadPicker, MapsLink, type Lead, type Trip, type Visit } from "./shared";
import { OpportunityPicker } from "./crmShared";
import { StaffPhotoThumb } from "./StaffPhotoThumb";
import { notifyDutyLocationRefresh } from "./DutyLocationTracker";

interface DueVisitRow {
  lead_id: number;
  lead_no: string;
  name: string;
  org_type: string;
  city: string | null;
  contact_person: string | null;
  phone: string | null;
  stage: string;
  next_followup: string | null;
  opportunity_id: number | null;
  opp_no: string | null;
  opp_season: string | null;
  opp_stage: string | null;
  next_action: string | null;
  next_action_date: string | null;
}

interface FieldMeData {
  me: { id: number; name: string; role_title: string | null } | null;
  trip: Trip | null;
  visits: Visit[];
  today: { km: number; visits: number; trips: number };
  month: { km: number; visits: number; days: number };
  due_today?: DueVisitRow[];
}

interface GpsFix {
  lat: number;
  lng: number;
  accuracy: number;
}

type GpsIssue = "denied" | "unavailable" | null;

const VISIT_PURPOSES = ["First visit", "Show samples", "Give quotation", "Follow-up", "Collect order"] as const;

/**
 * Ask the phone for its current GPS coordinates. Resolves `null` when location is denied or
 * unavailable so the field agent can still start/end their day or log a visit without a GPS pin.
 */
function requestGps(): Promise<{ fix: GpsFix | null; issue: GpsIssue; message?: string }> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      resolve({ fix: null, issue: "unavailable", message: "This device does not support GPS location." });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          fix: {
            lat: Number(pos.coords.latitude.toFixed(7)),
            lng: Number(pos.coords.longitude.toFixed(7)),
            accuracy: Math.round(pos.coords.accuracy),
          },
          issue: null,
        });
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          resolve({
            fix: null,
            issue: "denied",
            message: "Location permission is blocked. Allow Location in browser settings to attach GPS pins.",
          });
        } else {
          resolve({
            fix: null,
            issue: "unavailable",
            message: "Could not read GPS location. Check that Location (GPS) is turned on.",
          });
        }
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 },
    );
  });
}

/** The visiting card (or a photo of the place) as proof of a visit. */
async function addVisitPhoto(visitId: number, file: File) {
  const p = await preparePhoto(file);
  await filesApi.upload({ entityType: "field_visit", entityId: visitId, kind: "photo", file: p.file, thumb: p.thumb, caption: "Visiting card" });
}

function PhotoButton({ label, busy, onPick }: { label: string; busy?: boolean; onPick: (file: File) => void }) {
  return (
    <label className="inline-flex min-h-11 w-fit cursor-pointer items-center gap-2 rounded-xl border border-input bg-card px-3 text-sm font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-muted/50">
      <Camera className="h-4 w-4 text-primary" /> {busy ? "Saving…" : label}
      <input type="file" accept="image/*" capture="environment" className="sr-only" disabled={busy}
        onChange={(e) => { const f = e.target.files?.[0]; if (f) onPick(f); e.target.value = ""; }} />
    </label>
  );
}

/** Staff phone app — Visits tab: Start day (odometer + GPS), log client visits with GPS, End day, and today's route. */
export default function StaffVisits() {
  const { user } = useAuth();
  const { data, loading, reload } = useFetch<FieldMeData>("/field/me");

  const [fix, setFix] = useState<GpsFix | null>(null);
  const [gpsIssue, setGpsIssue] = useState<GpsIssue>(null);
  const [gpsMessage, setGpsMessage] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);

  // Start day form state
  const [startKm, setStartKm] = useState("");
  const [vehicle, setVehicle] = useState("Two-wheeler");
  const [tripPurpose, setTripPurpose] = useState("");
  const [starting, setStarting] = useState(false);
  const { markClean } = useUnsavedChanges(data?.trip?.status !== "open" && (!!tripPurpose || vehicle !== "Two-wheeler" || (startKm !== "" && startKm !== String(data?.trip?.end_km ?? ""))), "field-start-day");

  // Modals for logging visit and ending day
  const [visitOpen, setVisitOpen] = useState(false);
  const [visitPrefill, setVisitPrefill] = useState<DueVisitRow | null>(null);
  const [endOpen, setEndOpen] = useState(false);
  const [photoBusy, setPhotoBusy] = useState<number | null>(null);
  const addPhoto = async (visitId: number, file: File) => {
    setPhotoBusy(visitId);
    try { await addVisitPhoto(visitId, file); toast.success("Photo saved"); await reload(); }
    catch (e) { toast.error(errorMessage(e)); }
    finally { setPhotoBusy(null); }
  };

  const refreshGps = useCallback(async () => {
    setLocating(true);
    const res = await requestGps();
    setFix(res.fix);
    setGpsIssue(res.issue);
    setGpsMessage(res.message ?? null);
    setLocating(false);
    return res.fix;
  }, []);

  useEffect(() => {
    void refreshGps();
  }, [refreshGps]);

  // Prefill start km from the last closed trip's end km if available
  useEffect(() => {
    if (data?.trip?.status === "closed" && data.trip.end_km !== null && !startKm) {
      setStartKm(String(data.trip.end_km));
    }
  }, [data?.trip, startKm]);

  const handleStartDay = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!startKm.trim()) {
      toast.error("Enter your starting odometer reading (km)");
      return;
    }
    setStarting(true);
    try {
      const currentFix = fix ?? (await refreshGps());
      const r = await api.post("/field/trips/start", {
        start_km: Number(startKm),
        lat: currentFix?.lat ?? null,
        lng: currentFix?.lng ?? null,
        vehicle: vehicle.trim() || null,
        purpose: tripPurpose.trim() || null,
      }, { idempotencyKey: newIdempotencyKey() });
      toast.success(r.message || "Day started — safe travels");
      markClean(); setStartKm(""); setTripPurpose("");
      notifyDutyLocationRefresh();
      await reload();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setStarting(false);
    }
  };

  const trip = data?.trip ?? null;
  const isOpen = trip?.status === "open";
  const visits = data?.visits ?? [];

  return (
    <div className="space-y-4">
      <HeroBar
        eyebrow="Field marketing"
        title={isOpen ? "On the road" : "My Visits"}
        place={data?.me?.name ?? user?.name}
        right={<HeroAvatar name={user?.name} to="/staff-app/me" />}>
        <HeroStats items={[
          { label: "Today's km", value: km(data?.today.km ?? 0) },
          { label: "Today's visits", value: data?.today.visits ?? 0 },
          { label: "Month km", value: km(data?.month.km ?? 0) },
        ]} />
      </HeroBar>

      {/* GPS status / help banner */}
      {gpsIssue ? (
        <LocationHelpBanner issue={gpsIssue} message={gpsMessage} locating={locating} onRetry={() => void refreshGps()} />
      ) : fix ? (
        <div className="flex items-center justify-between gap-2 rounded-2xl border bg-card px-4 py-2.5 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5 text-success font-medium">
            <MapPin className="h-4 w-4" /> GPS ready (±{fix.accuracy} m)
          </span>
          <MapsLink lat={fix.lat} lng={fix.lng} label="My pin" />
        </div>
      ) : null}

      {loading && !data ? (
        <Loading />
      ) : !data?.me ? (
        <Empty icon={MapPinned} text="Your login is not linked to a staff record yet. Ask the office to link your login under Teams → Staff." />
      ) : !isOpen ? (
        /* Start Day card — modelled on EmployeeAttendancePage check-in */
        <Block title="Start your day on the road" icon={Navigation}>
          <form onSubmit={(e) => void handleStartDay(e)} className="space-y-3.5 p-4 pt-2">
            <TripFields startKm={startKm} setStartKm={setStartKm} vehicle={vehicle} setVehicle={setVehicle} purpose={tripPurpose} setPurpose={setTripPurpose} />
            <BigButton type="submit" busy={starting} disabled={!startKm.trim()}>
              <Navigation className="h-5 w-5" /> Start day
            </BigButton>
          </form>
        </Block>
      ) : (
        /* Active trip controls: Log visit + End day */
        <Block
          title={`Day started at ${formatTime(trip.start_at)}`}
          icon={Navigation}
          right={<Pill tone="success">Open trip</Pill>}>
          <BlockFacts items={[
            ["Start odometer", km(trip.start_km)],
            ["Start GPS", <MapsLink key="s" lat={trip.start_lat} lng={trip.start_lng} />],
            ["Clients visited", `${visits.length} ${visits.length === 1 ? "visit" : "visits"}`],
            ...(trip.vehicle ? [["Vehicle", trip.vehicle] as [string, string]] : []),
          ]} />
          <div className="grid grid-cols-1 gap-2.5 border-t p-4 sm:grid-cols-2">
            <Link className="flex min-h-11 items-center justify-center gap-2 rounded-lg border px-4 py-2 text-sm font-medium" to={`/staff-app/trips/${trip.id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link>
            <BigButton onClick={() => setVisitOpen(true)}>
              <Plus className="h-5 w-5" /> Log client visit
            </BigButton>
            <BigButton variant="danger" onClick={() => setEndOpen(true)}>
              <Flag className="h-5 w-5" /> End day
            </BigButton>
          </div>
        </Block>
      )}

      {/* Today's / current trip's visits list */}
      {visits.length > 0 ? (
        <List title={isOpen ? `Visits today (${visits.length})` : `Last trip's visits (${visits.length})`}>
          {visits.map((v, i) => (
            <div key={v.id}><Row
              avatar={<Avatar name={String(i + 1)} tone="primary" />}
              title={v.place_name}
              meta={formatTime(v.visited_at)}
              sub={[v.purpose, v.met_with && `Met ${v.met_with}`, v.outcome, v.notes].filter(Boolean).join(" · ") || "Visited"}
              end={<MapsLink lat={v.lat} lng={v.lng} label="Maps" />} />
              <div className="flex flex-wrap items-center gap-2 px-4 pb-3">
                {(v.photo_ids ?? []).map((id) => <StaffPhotoThumb key={id} fileId={id} label="Visiting card" />)}
                <PhotoButton label={v.photo_ids?.length ? "Another photo" : "Add visiting card photo"} busy={photoBusy === v.id} onPick={(f) => void addPhoto(v.id, f)} />
              </div></div>
          ))}
        </List>
      ) : isOpen ? (
        <Empty icon={MapPinned} text="No visits logged yet today. Tap Log client visit when you reach a school, college or hospital." />
      ) : null}

      {(data?.due_today?.length ?? 0) > 0 && (
        <List title={`Planned / Due visits today (${data!.due_today!.length})`}>
          {data!.due_today!.map((d) => (
            <Row
              key={`${d.lead_id}-${d.opportunity_id ?? 0}`}
              onClick={() => {
                if (!isOpen) {
                  toast.info("Start your day on the road first to log this visit.");
                  return;
                }
                setVisitPrefill(d);
                setVisitOpen(true);
              }}
              avatar={<Avatar name={d.name} tone="warning" />}
              title={d.name}
              meta={d.opp_no ? `${d.opp_no}${d.opp_season ? ` (${d.opp_season})` : ""}` : d.lead_no}
              sub={[d.city, d.contact_person, d.next_action ?? "Follow-up due"].filter(Boolean).join(" · ")}
              end={<Pill tone={isOpen ? "primary" : "muted"}>{isOpen ? "Log visit" : "Due"}</Pill>}
            />
          ))}
        </List>
      )}

      {trip && !isOpen && trip.status === "closed" && (
        <Block title="Last completed trip today" icon={CheckCircle2}>
          <BlockFacts items={[
            ["Start → End", `${formatTime(trip.start_at)} → ${formatTime(trip.end_at)}`],
            ["Odometer", `${km(trip.start_km)} → ${km(trip.end_km)}`],
            ["Distance travelled", km(trip.total_km)],
            ["Visits logged", trip.visits_count],
          ]} />
        </Block>
      )}

      {visitOpen && (
        <LogVisitDialog
          fix={fix}
          prefill={visitPrefill}
          refreshGps={refreshGps}
          onClose={() => { setVisitOpen(false); setVisitPrefill(null); }}
          onSaved={() => { setVisitOpen(false); setVisitPrefill(null); notifyDutyLocationRefresh(); void reload(); }}
        />
      )}

      {endOpen && trip && (
        <EndDayDialog
          trip={trip}
          fix={fix}
          refreshGps={refreshGps}
          onClose={() => setEndOpen(false)}
          onSaved={() => { setEndOpen(false); notifyDutyLocationRefresh(); void reload(); }}
        />
      )}
    </div>
  );
}

export function TripFields({ startKm, setStartKm, vehicle, setVehicle, purpose, setPurpose }: { startKm: string; setStartKm: (v: string) => void; vehicle: string; setVehicle: (v: string) => void; purpose: string; setPurpose: (v: string) => void }) {
  return <>
    <Field label="Starting odometer reading" required><NumberStepper autoFocus allowDecimal min={0} step={1} uom="km" placeholder="e.g. 52340" value={startKm} onChange={setStartKm} /></Field>
    <Field label="Vehicle"><ChoiceChips value={vehicle} onChange={(v) => setVehicle(String(v))} options={[{ value: "Two-wheeler", label: "Two-wheeler" }, { value: "Car", label: "Car" }, { value: "Bus / Auto", label: "Bus / Auto" }]} /></Field>
    <Field label="Area / purpose"><Input value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="e.g. Karur & Kulithalai schools" /></Field>
  </>;
}

function LocationHelpBanner({ issue, message, locating, onRetry }: {
  issue: GpsIssue; message: string | null; locating: boolean; onRetry: () => void;
}) {
  return (
    <Block className="border-warning/30 bg-warning/10">
      <div className="p-4 space-y-2 text-sm text-warning">
        <div className="flex items-start gap-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <div className="space-y-1">
            <p className="font-semibold">{issue === "denied" ? "Location permission is blocked" : "GPS location unavailable"}</p>
            <p className="text-xs opacity-90">
              {message ?? "Turn on Location (GPS) on your phone. You can still start your day and log visits without a GPS pin."}
            </p>
          </div>
        </div>
        <div className="pt-1">
          <button type="button" onClick={onRetry} disabled={locating}
            className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl border border-input bg-card px-3 text-xs font-semibold text-foreground shadow-sm transition-colors hover:border-primary/50 hover:bg-muted/50 disabled:cursor-not-allowed disabled:opacity-50">
            <MapPin className="h-3.5 w-3.5 text-primary" /> {locating ? "Checking GPS…" : "Try GPS again"}
          </button>
        </div>
      </div>
    </Block>
  );
}

function LogVisitDialog({
  fix, prefill, refreshGps, onClose, onSaved,
}: {
  fix: GpsFix | null;
  prefill?: DueVisitRow | null;
  refreshGps: () => Promise<GpsFix | null>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [kind, setKind] = useState<"lead" | "school" | "place">("lead");
  const [lead, setLead] = useState<(Lead & { current_opportunity_id?: number | null; current_opp_no?: string | null; current_opp_season?: string | null }) | null>(() =>
    prefill
      ? ({
          id: prefill.lead_id,
          lead_no: prefill.lead_no,
          name: prefill.name,
          org_type: prefill.org_type,
          city: prefill.city,
          contact_person: prefill.contact_person,
          phone: prefill.phone,
          stage: prefill.stage as Lead["stage"],
          current_opportunity_id: prefill.opportunity_id,
          current_opp_no: prefill.opp_no,
          current_opp_season: prefill.opp_season,
        } as Lead & { current_opportunity_id?: number | null; current_opp_no?: string | null; current_opp_season?: string | null })
      : null,
  );
  const [opportunityId, setOpportunityId] = useState<number | null>(prefill?.opportunity_id ?? null);
  const [oppLabel, setOppLabel] = useState<string | null>(
    prefill?.opp_no ? `${prefill.opp_no}${prefill.opp_season ? ` (${prefill.opp_season})` : ""}` : null,
  );
  const [schoolId, setSchoolId] = useState<number | null>(null);
  const [placeName, setPlaceName] = useState("");
  const [purpose, setPurpose] = useState("Show samples");
  const [metWith, setMetWith] = useState("");
  const [outcome, setOutcome] = useState("");
  const [notes, setNotes] = useState("");
  const [followupDays, setFollowupDays] = useState("3");
  const [photo, setPhoto] = useState<File | null>(null);

  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()}
      title="Log client visit"
      description="Records where you visited with your phone's GPS coordinates. Visiting a new or contacted lead moves it to Visited."
      size="md" submitLabel="Save visit"
      onSubmit={async ({ idempotencyKey }) => {
        const currentFix = fix ?? (await refreshGps());
        const nextFollowup = followupDays ? addDaysIso(todayIso(), Number(followupDays)) : null;
        const r = await api.post<Visit>("/field/visits", {
          lead_id: kind === "lead" ? lead?.id ?? null : null,
          opportunity_id: kind === "lead" ? opportunityId : null,
          school_id: kind === "school" ? schoolId : null,
          place_name: kind === "place" ? placeName.trim() || null : (lead?.name ?? null),
          lat: currentFix?.lat ?? null,
          lng: currentFix?.lng ?? null,
          accuracy_m: currentFix?.accuracy ?? null,
          purpose: purpose.trim() || null,
          met_with: metWith.trim() || null,
          outcome: outcome.trim() || null,
          notes: notes.trim() || null,
          next_followup: nextFollowup,
        }, { idempotencyKey });
        // The visit is saved either way; a photo that did not go can be added from the list.
        if (photo) await addVisitPhoto(r.data.id, photo).catch((e) => toast.error(`Visit saved, but not the photo: ${errorMessage(e)}`));
        onSaved();
        return r;
      }}>
      <Field label="Who did you visit?">
        <SegmentedControl size="sm" value={kind} onChange={(v) => setKind(v)} ariaLabel="Place type"
          options={[
            { value: "lead", label: "Lead" },
            { value: "school", label: "School" },
            { value: "place", label: "Other place" },
          ]} />
      </Field>
      {kind === "lead" && (
        <>
          <Field label="Lead">
            <LeadPicker
              value={lead?.id}
              selectedLabel={lead?.name}
              onChange={(l) => {
                const lv = l as (Lead & { current_opportunity_id?: number | null; current_opp_no?: string | null; current_opp_season?: string | null }) | null;
                setLead(lv);
                setOpportunityId(lv?.current_opportunity_id ?? null);
                setOppLabel(lv?.current_opp_no ? `${lv.current_opp_no}${lv.current_opp_season ? ` (${lv.current_opp_season})` : ""}` : null);
              }}
              placeholder="e.g. Sri Vidya Mandir School"
            />
          </Field>
          {lead && (
            <Field label="Season opportunity">
              <OpportunityPicker
                value={opportunityId}
                leadId={lead.id}
                selectedLabel={oppLabel}
                onChange={(o) => {
                  setOpportunityId(o?.id ?? null);
                  setOppLabel(o ? `${o.opp_no} (${o.season})` : null);
                }}
                placeholder="e.g. 2026–27 Uniforms"
              />
            </Field>
          )}
        </>
      )}
      {kind === "school" && (
        <Field label="School">
          <SchoolSelect value={schoolId} onChange={setSchoolId} placeholder="Search school…" />
        </Field>
      )}
      {kind === "place" && (
        <Field label="Place name">
          <Input autoFocus value={placeName} onChange={(e) => setPlaceName(e.target.value)} placeholder="e.g. Holy Cross Hospital, Karur" />
        </Field>
      )}

      <Field label="Purpose">
        <div className="space-y-2">
          <ChoiceChips ariaLabel="Purpose presets" value={purpose} onChange={(v) => setPurpose(v as string)}
            options={VISIT_PURPOSES.map((p) => ({ value: p, label: p }))} />
          <Input value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="e.g. Discuss sample feedback" />
        </div>
      </Field>

      <Field label="Who you met">
        <Input value={metWith} onChange={(e) => setMetWith(e.target.value)} placeholder="e.g. Principal, office head" />
      </Field>

      <Field label="Outcome">
        <Input value={outcome} onChange={(e) => setOutcome(e.target.value)} placeholder="e.g. Principal liked samples, asked for quotation" />
      </Field>

      <Field label="Next follow-up">
        <ChoiceChips value={followupDays} onChange={(v) => setFollowupDays(v as string)}
          options={[...FOLLOWUP_DAYS.map((f) => ({ value: f.value, label: f.label })), { value: "", label: "None" }]} />
      </Field>

      <Field label="Visiting card or photo" hint={photo ? photo.name : "Proof of the visit"}>
        <PhotoButton label={photo ? "Take it again" : "Take photo"} onPick={setPhoto} />
      </Field>

      <Field label="Notes">
        <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Meet transport officer next Tuesday" />
      </Field>
    </FormDialog>
  );
}

function EndDayDialog({
  trip, fix, refreshGps, onClose, onSaved,
}: {
  trip: Trip;
  fix: GpsFix | null;
  refreshGps: () => Promise<GpsFix | null>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [endKm, setEndKm] = useState("");
  const diff = endKm && Number(endKm) >= trip.start_km ? Math.round((Number(endKm) - trip.start_km) * 10) / 10 : null;

  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()}
      title="End your day" confirmSubmit={{ title: "End your day?", body: "This closes the field trip with the entered odometer reading and travelled distance.", confirmLabel: "End day" }}
      description={`Started at ${km(trip.start_km)}. Enter your closing odometer reading to finish today's trip.`}
      size="sm" submitLabel="End day"
      onSubmit={async ({ idempotencyKey }) => {
        const currentFix = fix ?? (await refreshGps());
        const r = await api.post(`/field/trips/${trip.id}/end`, {
          end_km: Number(endKm),
          lat: currentFix?.lat ?? null,
          lng: currentFix?.lng ?? null,
        }, { idempotencyKey });
        onSaved();
        return r;
      }}>
      <Field label="Closing odometer reading" required
        hint={diff !== null ? `Distance travelled today: ${km(diff)}` : `Must be ${km(trip.start_km)} or higher`}>
        <NumberStepper
          autoFocus
          allowDecimal
          min={trip.start_km}
          step={1}
          uom="km"
          placeholder={`e.g. ${Math.round(trip.start_km + 25)}`}
          value={endKm}
          onChange={setEndKm}
        />
      </Field>
    </FormDialog>
  );
}
