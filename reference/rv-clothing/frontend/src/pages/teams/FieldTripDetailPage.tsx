import { StaffPhotoThumb } from "./StaffPhotoThumb";
import { useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { CalendarDays, Car, Flag, MapPin, Navigation, Pencil, Phone, Receipt, Route, Satellite, Timer, Wrench } from "lucide-react";
import { FormDialog } from "@/components/erp/FormDialog";
import { RecordRoute } from "@/components/erp/recordSurface";
import { DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { NumberStepper } from "@/components/forms";
import { Field } from "@/components/raymond/Field";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { StatusBadge } from "@/components/StatusBadge";
import { useRecord } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { formatDate, formatTime } from "@/lib/format";
import { km, MapsLink } from "./shared";

export default function FieldTripDetailPage() {
  const params = useParams();
  const navigate = useNavigate();
  const phone = useLocation().pathname.startsWith("/staff-app/");
  const id = Number(params.id) > 0 ? Number(params.id) : null;
  const { data: r, loading, error, reload } = useRecord<Record<string, any>>("/field/trips", id);
  const [forceCloseOpen, setForceCloseOpen] = useState(false);
  const [amendOpen, setAmendOpen] = useState(false);

  const recordTravelExpense = () => {
    if (!r) return;
    const totalKm = Number(r.total_km ?? 0);
    const isCar = String(r.vehicle ?? "").toLowerCase().includes("car");
    const rate = Number(isCar ? (r.travel_rates?.car ?? 0) : (r.travel_rates?.two_wheeler ?? 0));
    const suggested = rate > 0 && totalKm > 0 ? Math.round(totalKm * rate * 100) / 100 : undefined;
    const desc = `Field trip #${r.id} (${formatDate(r.trip_date)}${r.staff_name ? ` · ${r.staff_name}` : ""} · ${km(totalKm)}${r.vehicle ? ` · ${r.vehicle}` : ""})`;
    const firstVisit = Array.isArray(r.visits) && r.visits.length > 0 ? r.visits[0] : null;
    const visitId = firstVisit?.id ? Number(firstVisit.id) : null;
    const query = visitId ? `?ref_type=visit&ref_id=${visitId}` : "";
    navigate(`/accounts/expenses/new${query}`, {
      state: {
        prefillExpense: {
          ...(visitId ? { ref_type: "visit", ref_id: visitId, ref_label: firstVisit?.place_name ?? null } : {}),
          staff_id: r.staff_id,
          description: desc,
          taxable: suggested ? String(suggested) : undefined,
        },
      },
    });
  };

  return (
    <RecordRoute backTo={phone ? "/staff-app/visits" : "/teams/field"} backLabel="Field visits" code="TM-02">
      <RecordDrawer
        open
        onOpenChange={() => undefined}
        title={r ? `Trip ${r.id}${r.staff_name ? ` — ${r.staff_name}` : ""}` : "Trip"}
        badge={r && <StatusBadge value={r.status} />}
        icon={Navigation}
        eyebrow="Field trip"
        subtitle={r ? [r.staff_code, r.staff_role_title].filter(Boolean).join(" · ") || undefined : undefined}
        loading={loading}
        error={error}
        wide
        facts={r ? [
          { icon: CalendarDays, label: "Day", value: formatDate(r.trip_date) },
          ...(r.vehicle ? [{ icon: Car, label: "Vehicle", value: r.vehicle }] : []),
          ...(r.staff_phone ? [{ icon: Phone, label: "Mobile", value: r.staff_phone, href: `tel:${r.staff_phone}` }] : []),
        ] : undefined}
        figures={r ? [
          { label: "Distance", value: r.total_km !== null ? km(Number(r.total_km)) : "In progress", sub: `${km(Number(r.start_km))} to ${r.end_km !== null ? km(r.end_km) : "now"}`, icon: Route },
          { label: "GPS distance", value: Number(r.gps_km ?? 0) > 0 ? km(Number(r.gps_km)) : "—", sub: "straight line, to check", icon: Satellite },
          { label: "Clients visited", value: (r.visits ?? []).length, icon: MapPin },
          { label: "Started", value: formatTime(r.start_at), sub: r.end_at ? `ended ${formatTime(r.end_at)}` : "still on the road", icon: Timer },
        ] : undefined}
        next={r ? (r.status === "closed"
          ? <NextStepBanner step={{ title: "This trip is finished", detail: phone ? "Nothing more to do." : "Add its travel cost to the books if you pay for it.", action: null, done: true }}
              action={!phone ? <Button onClick={recordTravelExpense}><Receipt className="h-4 w-4" /> Record travel expense</Button> : undefined} />
          : <NextStepBanner step={{ title: "The agent is still on the road", detail: "The agent ends the trip in the Staff app with the last odometer reading.", action: null }} />) : undefined}
        side={r ? <Panel title="Details"><Facts cols={2} items={[
          ["Purpose", r.purpose],
          ["Start odometer", km(Number(r.start_km))],
          ["Start place", <MapsLink key="s" lat={r.start_lat} lng={r.start_lng} label="Start in Maps" />],
          ["End odometer", km(r.end_km)],
          ["End place", <MapsLink key="e" lat={r.end_lat} lng={r.end_lng} label="End in Maps" />],
        ]} /></Panel> : undefined}
        actions={
          r && (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={!r.can_edit}
                title={!r.can_edit ? "You can change only your own trip, while it is open." : undefined}
                asChild={!!r.can_edit}
              >
                {r.can_edit ? (
                  <Link to={`${phone ? "/staff-app/trips" : "/teams/field/trips"}/${r.id}/edit`}>
                    <Pencil className="h-4 w-4" /> Edit
                  </Link>
                ) : (
                  <>
                    <Pencil className="h-4 w-4" /> Edit
                  </>
                )}
              </Button>
              {r.can_supervise && r.status === "open" && (
                <Button size="sm" variant="outline" onClick={() => setForceCloseOpen(true)}>
                  <Flag className="h-4 w-4" /> End this trip
                </Button>
              )}
              {r.can_supervise && r.status === "closed" && (
                <Button size="sm" variant="outline" onClick={() => setAmendOpen(true)}>
                  <Wrench className="h-4 w-4" /> Amend odometer
                </Button>
              )}
            </>
          )
        }
      >
        {r && (
          <>
            <DrawerSection title="Client visits">
            <MiniTable
              rows={(r.visits ?? []) as Record<string, any>[]}
              empty="No client visits logged on this trip."
              columns={[
                { label: "Visited", render: (v) => formatTime(v.visited_at) },
                {
                  label: "Place or lead",
                  render: (v) => (
                    <div>
                      <p className="font-medium">{v.place_name}</p>
                      {(v.lead_id || v.opportunity_id) && (
                        <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs">
                          {v.lead_id && (
                            <Link className="text-primary hover:underline" to={`/teams/leads/${v.lead_id}`}>
                              {v.lead_no ?? `Lead #${v.lead_id}`}
                            </Link>
                          )}
                          {v.opportunity_id && (
                            <Link className="font-mono text-primary hover:underline" to={`/teams/leads/opportunities/${v.opportunity_id}`}>
                              {v.opp_no ?? `Opp #${v.opportunity_id}`}{v.opp_season ? ` (${v.opp_season})` : ""}
                            </Link>
                          )}
                        </p>
                      )}
                    </div>
                  ),
                },
                { label: "Purpose", render: (v) => <div>{v.purpose ?? "—"}{v.met_with && <p className="text-xs text-muted-foreground">Met {v.met_with}</p>}</div> },
                { label: "Result", render: (v) => <div>{v.outcome ?? "—"}{v.notes && <p className="text-xs text-muted-foreground">{v.notes}</p>}</div> },
                { label: "Next follow-up", render: (v) => (v.next_followup ? formatDate(v.next_followup) : "—") },
                                { label: "Photo", render: (v) => v.photo_ids?.length ? <span className="flex flex-wrap gap-1">{(v.photo_ids as number[]).map((id) => <StaffPhotoThumb key={id} fileId={id} label="Card" />)}</span> : "—" },
                { label: "GPS", render: (v) => <MapsLink lat={v.lat} lng={v.lng} label="Maps" /> },
              ]}
            />
            </DrawerSection>
          </>
        )}
      </RecordDrawer>

      {forceCloseOpen && r && (
        <ForceCloseTripDialog
          trip={r}
          onClose={() => setForceCloseOpen(false)}
          onSaved={() => {
            setForceCloseOpen(false);
            void reload();
          }}
        />
      )}

      {amendOpen && r && (
        <AmendOdometerDialog
          trip={r}
          onClose={() => setAmendOpen(false)}
          onSaved={() => {
            setAmendOpen(false);
            void reload();
          }}
        />
      )}
    </RecordRoute>
  );
}

function ForceCloseTripDialog({
  trip,
  onClose,
  onSaved,
}: {
  trip: Record<string, any>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [endKm, setEndKm] = useState(String(trip.start_km ?? 0));
  const [reason, setReason] = useState("");
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`End trip ${trip.id}`}
      description="Use this when the agent forgot to end the trip. Your reason is kept with the trip."
      size="sm"
      submitLabel="End this trip"
      disabled={!endKm || !reason.trim()}
      onSubmit={async ({ idempotencyKey }) => {
        const res = await api.post(
          `/field/trips/${trip.id}/end`,
          { end_km: Number(endKm), reason: reason.trim() },
          { idempotencyKey },
        );
        onSaved();
        return res;
      }}
    >
      <Field label="Last odometer reading (km)" required>
        <NumberStepper allowDecimal min={Number(trip.start_km ?? 0)} uom="km" value={endKm} onChange={setEndKm} />
      </Field>
      <Field label="Reason" required>
        <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Agent forgot to close trip before phone battery died" />
      </Field>
    </FormDialog>
  );
}

function AmendOdometerDialog({
  trip,
  onClose,
  onSaved,
}: {
  trip: Record<string, any>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [startKm, setStartKm] = useState(String(trip.start_km ?? 0));
  const [endKm, setEndKm] = useState(String(trip.end_km ?? trip.start_km ?? 0));
  const [reason, setReason] = useState("");
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Amend odometer · trip ${trip.id}`}
      description="Correct the readings of a finished trip. The old readings are kept in the history."
      size="sm"
      submitLabel="Save amendment"
      disabled={!startKm || !endKm || !reason.trim()}
      onSubmit={async ({ idempotencyKey }) => {
        const res = await api.put(
          `/field/trips/${trip.id}`,
          { start_km: Number(startKm), end_km: Number(endKm), reason: reason.trim() },
          { idempotencyKey },
        );
        onSaved();
        return res;
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="Start odometer (km)" required>
          <NumberStepper allowDecimal min={0} uom="km" value={startKm} onChange={setStartKm} />
        </Field>
        <Field label="End odometer (km)" required>
          <NumberStepper allowDecimal min={Number(startKm || 0)} uom="km" value={endKm} onChange={setEndKm} />
        </Field>
      </div>
      <Field label="Reason" required>
        <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Typo in closing reading verified against odometer photo" />
      </Field>
    </FormDialog>
  );
}
