import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { DetailFieldGrid } from "@/components/DetailFieldGrid";
import { RecordDetailPage } from "@/components/RecordDetailPage";
import { RecordProfileHeader } from "@/components/RecordProfileHeader";
import { DetailTimeline, type TimelineItem } from "@/components/DetailTimeline";
import { InlineField } from "@/components/InlineField";
import { PageLoadingSkeleton } from "@/components/PageLoadingSkeleton";
import { SectionCard } from "@/components/SectionCard";
import { StatCard } from "@/components/StatCard";
import { PaginationBar } from "@/components/PaginationBar";
import { EntityDocumentsPanel } from "@/components/EntityDocumentsPanel";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Skeleton } from "@/components/ui/skeleton";
import { useCardPagedRows } from "@/hooks/usePagedRows";
import { CARD_PAGE_SIZES } from "@/types/mptv/common";
import { vehicleApi } from "@/lib/api/mptv/vehicles";
import { dash, formatDate, formatDateTime, humanise, inr, statusClass } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import { Car, Gauge, Pencil, Route as RouteIcon, ShieldCheck, Wrench } from "lucide-react";
import type { VehicleDetail as VehicleDetailType, VehicleMaintenance } from "@/types/mptv/vehicles";

/**
 * Vehicle detail — req.md v2 §3.5.
 *
 * A trip is two events, not one row: taken out, and brought back. The trips
 * table on the list page shows both as columns, which reads as two dates about
 * one thing. Here each trip becomes a pair on the timeline, so an open trip
 * shows as exactly what it is — a departure with no return under it.
 */
/**
 * A date with what it means beside it.
 *
 * "12 Mar 2026" makes the reader do the arithmetic; "in 8 days" is the answer
 * they wanted. Colour only where it changes what somebody does — passed, or
 * close enough to act on.
 */
function ExpiryText({ date, days, verb = "ago" }: {
  date: string | null | undefined;
  days: number | null;
  verb?: string;
}) {
  if (!date || days === null) {
    // Not blank: an empty cell reads as "does not apply" when it means
    // "nobody has recorded it".
    return <span className="text-muted-foreground">Not recorded</span>;
  }
  const tone = days < 0 ? "text-destructive" : days <= 30 ? "text-warning" : "text-card-foreground";
  return (
    <span className={tone}>
      {formatDate(date)}
      <span className="block text-xs opacity-80">
        {days < 0
          ? `${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"} ${verb}`
          : `in ${days} day${days === 1 ? "" : "s"}`}
      </span>
    </span>
  );
}

/**
 * Trips per page on the timeline.
 *
 * The card shows the last few runs of a van, not its whole ledger — five is
 * what fits beside the record without the column becoming a scroll of its own,
 * and the rest are two clicks away rather than a different page.
 */

export default function VehicleDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [vehicle, setVehicle] = useState<VehicleDetailType | null>(null);
  const [loading, setLoading] = useState(true);
  const [services, setServices] = useState<VehicleMaintenance[]>([]);
  const [servicesLoading, setServicesLoading] = useState(true);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    vehicleApi.get(id)
      .then((res) => setVehicle(res.data))
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : "Vehicle not found");
        navigate("/vehicles");
      })
      .finally(() => setLoading(false));
  }, [id, navigate]);

  // Its own request: the history is a table of its own and show() already sends
  // fifty movements. A failure here leaves an empty card rather than a toast —
  // the vehicle's own fetch is the one that decides whether this page can be
  // read at all.
  useEffect(() => {
    if (!id) return;
    setServicesLoading(true);
    vehicleApi.maintenance(id)
      .then((res) => setServices(res.data ?? []))
      .catch(() => setServices([]))
      .finally(() => setServicesLoading(false));
  }, [id]);

  const movements = vehicle?.movements ?? [];

  /*
   * Paged by TRIP, not by timeline row.
   *
   * A trip becomes a departure and, once it is closed, a return — so slicing
   * the flattened events would leave a departure at the foot of one page and
   * its return at the head of the next, which is the one thing this timeline
   * exists to keep together.
   *
   * Newest first, said here rather than assumed: show() sends them
   * ORDER BY taken_at DESC today, and the card should not quietly start
   * reading backwards if that query is ever reordered.
   */
  const trips = useMemo(
    () => [...(vehicle?.movements ?? [])].sort((a, b) => (
      a.taken_at < b.taken_at ? 1 : a.taken_at > b.taken_at ? -1 : b.id - a.id
    )),
    [vehicle],
  );
  // usePagedRows clamps the page as well as slicing it, so a reload that
  // returns fewer trips than the page being read lands on the last real page
  // instead of an empty card.
  const tripPage = useCardPagedRows(trips);
  const servicePage = useCardPagedRows(services);

  if (loading) return <PageLoadingSkeleton />;
  if (!vehicle) return null;

  // Each trip contributes its departure and, when it exists, its return. A trip
  // still open contributes a pending row instead, which is the thing worth
  // seeing on this page.
  const timeline: TimelineItem[] = tripPage.rows.flatMap((m) => {
    const out: TimelineItem = {
      label: "Taken out",
      at: m.taken_at,
      by: [m.employee_name, m.ticket_number].filter(Boolean).join(" · ") || null,
      tone: "warn",
      description: (
        <>
          <span className="block">
            {dash(m.purpose)}
            {m.destination ? ` → ${m.destination}` : ""}
          </span>
          {m.odometer_start != null && (
            <span className="block text-xs text-muted-foreground">
              Odometer out {m.odometer_start.toLocaleString("en-IN")} km
            </span>
          )}
          {m.notes && <span className="block text-xs text-muted-foreground">{m.notes}</span>}
        </>
      ),
    };

    const back: TimelineItem = {
      label: "Brought back",
      at: m.returned_at,
      by: m.employee_name,
      tone: m.returned_at ? "done" : "pending",
      description: m.returned_at ? (
        <span className="block text-xs text-muted-foreground">
          {m.odometer_end != null
            ? `Odometer in ${m.odometer_end.toLocaleString("en-IN")} km`
            : "No closing odometer reading"}
          {m.distance_km != null && ` · ${m.distance_km.toLocaleString("en-IN")} km covered`}
        </span>
      ) : (
        <span className="block text-xs text-muted-foreground">Still out</span>
      ),
    };

    /*
     * Return BEFORE departure, because the card runs newest-first.
     *
     * The trips themselves are sorted newest-first, but each one was expanded
     * as [taken out, brought back] — and a return happens AFTER the departure
     * it closes. So the card changed direction every two rows: descending
     * between trips, ascending inside one. Reading down it, the most recent
     * thing that happened to the vehicle was never the top row.
     *
     * Emitting the return first makes the whole list one direction, so the top
     * row is always the latest event on record. An open trip has no return
     * time at all and renders as "Still out", which belongs at the top for the
     * same reason: it is the vehicle's current state.
     */
    return [back, out];
  });

  const openTrip = movements.find((m) => m.is_open) ?? null;

  /*
   * Distance comes from the SERVER's rollup, not from the movements on screen.
   *
   * The rollup remains the source for these totals even though the complete trip
   * history is now paged below. Keeping the arithmetic on the server means the
   * displayed total cannot drift from the movement ledger.
   */
  const usage  = vehicle.usage;
  const totalKm = usage?.km ?? movements.reduce((sum, m) => sum + (m.distance_km ?? 0), 0);

  /** Days until a date, or null when there is no date. Negative means passed. */
  const daysUntil = (date: string | null | undefined) =>
    date ? Math.round((new Date(`${date}T00:00:00`).getTime() - Date.now()) / 86_400_000) : null;

  const insuranceIn = daysUntil(vehicle.insurance_expiry);
  const fitnessIn   = daysUntil(vehicle.fitness_expiry);
  const serviceIn   = daysUntil(vehicle.next_maintenance_date);

  return (
    <RecordDetailPage>
      {/* A van is asked about by what kind it is and whether its papers are
          still in date — not by an internal base assignment. */}
      <RecordProfileHeader
        backTo="/vehicles"
        backLabel="Vehicles"
        crumb={vehicle.registration}
        icon={Car}
        eyebrow={vehicle.vehicle_code}
        status={
          <>
            <Badge className={cn("border capitalize", statusClass(vehicle.status))}>
              {humanise(vehicle.status)}
            </Badge>
            <Badge
              className={cn(
                "border capitalize",
                statusClass(vehicle.is_out ? "out" : "in"),
              )}
            >
              {vehicle.is_out ? "Out" : "In"}
            </Badge>
          </>
        }
        title={vehicle.registration}
        subtitle={
          <>
            <Car className="h-3.5 w-3.5" aria-hidden />
            <span>{`${dash(vehicle.make)} ${dash(vehicle.model)}`}</span>
            <span aria-hidden>·</span>
            <span>{humanise(vehicle.vehicle_type)}</span>
          </>
        }
        facts={[
          { icon: Car, label: "Type", value: humanise(vehicle.vehicle_type) },
          { icon: ShieldCheck, label: "Insurer", value: vehicle.insurance_provider ?? "" },
          {
            icon: Wrench, label: "Last serviced",
            value: vehicle.last_maintenance_date ? formatDate(vehicle.last_maintenance_date) : "",
          },
        ]}
        actions={
          <Button size="sm" onClick={() => navigate(`/vehicles/${vehicle.id}/edit`)}>
            <Pencil className="h-4 w-4" /> Edit Vehicle
          </Button>
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <StatCard surface="tint" accent="sky"
          title="Trips recorded"
          value={String(movements.length)}
          subtitle={openTrip ? "One trip still open" : "All trips closed"}
          icon={RouteIcon}
          subtitleColor={openTrip ? "primary" : "muted"}
        />
        <StatCard surface="tint" accent="violet"
          title="Distance covered"
          value={`${totalKm.toLocaleString("en-IN")} km`}
          subtitle={usage
            ? [
                usage.km_30d ? `${usage.km_30d.toLocaleString("en-IN")} km in 30 days` : "nothing in 30 days",
                // The caveat travels with the number. A total built from half
                // the trips should not read like a complete one.
                usage.unmeasured_trips ? `${usage.unmeasured_trips} trip${usage.unmeasured_trips === 1 ? "" : "s"} unmeasured` : "",
              ].filter(Boolean).join(" · ")
            : "Across closed trips"}
          icon={Gauge}
          subtitleColor={usage?.unmeasured_trips ? "primary" : "muted"}
        />
        <StatCard surface="tint" accent="emerald"
          title="Currently with"
          value={vehicle.is_out ? dash(vehicle.driver_name) : "In"}
          subtitle={vehicle.is_out && vehicle.out_since ? `Since ${formatDateTime(vehicle.out_since)}` : "Available"}
          icon={Car}
          subtitleColor="muted"
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <SectionCard title="Vehicle">
            <DetailFieldGrid>
              <InlineField label="Vehicle code"  value={vehicle.vehicle_code} />
              <InlineField label="Registration"  value={vehicle.registration} />
              <InlineField label="Make"          value={vehicle.make} />
              <InlineField label="Model"         value={vehicle.model} />
              <InlineField label="Type"          display={humanise(vehicle.vehicle_type)} />
              <InlineField label="Status"        display={humanise(vehicle.status)} />
              <InlineField label="Added"         display={formatDateTime(vehicle.created_at)} />
            </DetailFieldGrid>
          </SectionCard>

          {/* Insurance, fitness and servicing — the three dates that decide
              whether this vehicle should be on the road today. Each is coloured
              only when it is worth reading: passed is destructive, inside a
              month is a warning, and everything else is plain. */}
          <SectionCard title="Papers and servicing"
                       subtitle="Insurance and fitness are what make it legal; the service date is what keeps it running">
            <DetailFieldGrid>
              <InlineField label="Insurer"        value={vehicle.insurance_provider || null} />
              <InlineField label="Policy company" value={vehicle.insurance_company || null} />
              <InlineField label="Policy number"  value={vehicle.insurance_policy_no || null} />
              <InlineField
                label="Insurance expires"
                display={<ExpiryText date={vehicle.insurance_expiry} days={insuranceIn} />}
              />
              <InlineField
                label="Fitness (FC) expires"
                display={<ExpiryText date={vehicle.fitness_expiry} days={fitnessIn} />}
              />
              <InlineField label="Last serviced"  display={formatDate(vehicle.last_maintenance_date)} />
              <InlineField
                label="Next service due"
                display={<ExpiryText date={vehicle.next_maintenance_date} days={serviceIn} verb="overdue" />}
              />
              <InlineField label="Odometer (last reading)"
                           display={usage?.highest_reading
                             ? `${usage.highest_reading.toLocaleString("en-IN")} km`
                             : "—"} />
              <InlineField label="Trips on record" display={String(usage?.trips ?? movements.length)} />
            </DetailFieldGrid>
          </SectionCard>

          {/* The card above holds the schedule — one date that each service
              overwrites. This is the ledger behind it: what was actually done,
              by whom, and what it cost. */}
          <SectionCard title="Service history"
                       subtitle="Every visit to the garage, newest first"
                       bodyPadding="">
            <ScrollableX>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/50">
                    {["Date", "Type", "Odometer", "Garage", "Cost", "Notes"].map((h) => (
                      <th key={h} className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {servicesLoading && Array.from({ length: 5 }).map((_, i) => (
                    <tr key={i} className="border-b">
                      {Array.from({ length: 6 }).map((__, j) => (
                        <td key={j} className="py-3 px-4"><Skeleton className="h-4 w-20" /></td>
                      ))}
                    </tr>
                  ))}
                  {!servicesLoading && services.length === 0 && (
                    <EmptyTableRow colSpan={6} message="No service on record for this vehicle" />
                  )}
                  {!servicesLoading && servicePage.rows.map((service) => (
                    <tr key={service.id} className="border-b hover:bg-muted/30 transition-colors">
                      <td className="py-3 px-4 font-medium text-card-foreground">{formatDate(service.service_date)}</td>
                      <td className="py-3 px-4">
                        <Badge className={cn("border capitalize", statusClass(service.service_type))}>
                          {humanise(service.service_type)}
                        </Badge>
                      </td>
                      {/* No reading and a reading of zero are different answers,
                          and only one of them is ever true. */}
                      <td className="py-3 px-4 text-muted-foreground">
                        {service.odometer != null ? `${service.odometer.toLocaleString("en-IN")} km` : "—"}
                      </td>
                      <td className="py-3 px-4 text-card-foreground">{dash(service.garage)}</td>
                      <td className="py-3 px-4 text-card-foreground">{inr(service.cost)}</td>
                      <td className="py-3 px-4 text-muted-foreground">{dash(service.notes)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableX>
            {!servicesLoading && servicePage.total > CARD_PAGE_SIZES[0] && (
              <div className="border-t px-4 py-3">
                <PaginationBar
                  page={servicePage.page}
                  totalPages={servicePage.totalPages}
                  total={servicePage.total}
                  onPage={servicePage.setPage}
                  perPage={servicePage.size}
                  onPerPage={servicePage.setSize}
                  sizes={CARD_PAGE_SIZES}
                  itemLabel="services"
                />
              </div>
            )}
          </SectionCard>

          <EntityDocumentsPanel
            entity="vehicles"
            id={vehicle.id}
            title="Papers on file"
            description="The insurance certificate and the RC book. A PDF or a photo of each."
          />

          {vehicle.notes && (
            <SectionCard title="Notes">
              <p className="text-sm text-card-foreground whitespace-pre-line">{vehicle.notes}</p>
            </SectionCard>
          )}

          {openTrip && (
            <SectionCard title="Open trip" subtitle="This vehicle has not been brought back yet">
              <DetailFieldGrid>
                <InlineField label="Driver"       value={openTrip.employee_name} />
                <InlineField label="Purpose"      value={openTrip.purpose} />
                <InlineField label="Destination"  value={openTrip.destination} />
                <InlineField label="Against ticket" value={openTrip.ticket_number} />
                <InlineField label="Taken at"     display={formatDateTime(openTrip.taken_at)} />
                <InlineField label="Odometer out" value={openTrip.odometer_start} />
              </DetailFieldGrid>
            </SectionCard>
          )}
        </div>

        <div className="space-y-6">
          <SectionCard title="Trip history" subtitle="Every departure and return on record, newest first">
            <DetailTimeline items={timeline} empty="This vehicle has never been taken out" />
            {/*
              The shared bar, like every other card on a detail page — the
              hand-rolled prev/next it replaces could not offer a page size, and
              a trip card that pages differently from a ledger card is one more
              thing to learn for nothing. Trips stay newest-first, so page 2 is
              older, not newer.
            */}
            {tripPage.total > CARD_PAGE_SIZES[0] && (
              <div className="border-t mt-4 pt-3">
                <PaginationBar
                  page={tripPage.page}
                  totalPages={tripPage.totalPages}
                  total={tripPage.total}
                  onPage={tripPage.setPage}
                  perPage={tripPage.size}
                  onPerPage={tripPage.setSize}
                  sizes={CARD_PAGE_SIZES}
                  itemLabel="trips"
                />
              </div>
            )}
          </SectionCard>
        </div>
      </div>
    </RecordDetailPage>
  );
}
