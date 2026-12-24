import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowRight, Boxes, Building2, Loader2, MapPin, Pencil, Plus, Radio, Users, Wrench } from "lucide-react";
import { toast } from "sonner";
import { RecordDetailPage } from "@/components/RecordDetailPage";
import { DetailFieldGrid } from "@/components/DetailFieldGrid";
import { RecordProfileHeader } from "@/components/RecordProfileHeader";
import { PaginationBar } from "@/components/PaginationBar";
import { StatusPill } from "@/components/StatusPill";
import { MapThumbnail } from "@/components/MapThumbnail";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { InlineField } from "@/components/InlineField";
import { PageLoadingSkeleton } from "@/components/PageLoadingSkeleton";
import { SectionCard } from "@/components/SectionCard";
import { StatCard } from "@/components/StatCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { RecordCombobox, type ComboOption } from "@/components/RecordCombobox";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Skeleton } from "@/components/ui/skeleton";
import { useCardPagedRows } from "@/hooks/usePagedRows";
import { hubApi } from "@/lib/api/mptv/hubs";
import { machineApi } from "@/lib/api/mptv/machines";
import { coords, dash, humanise, inr, statusClass } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import { CARD_PAGE_SIZES } from "@/types/mptv/common";
import type { HubDetail as HubDetailType } from "@/types/mptv/hubs";
import type { Machine } from "@/types/mptv/machines";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import "./HubDetail.css";

/**
 * Hub detail — req.md §9.
 *
 * A hub is a place with people attached to it, and the list could only ever
 * show the place. The sheet fields from migration 126 — taluk, district, the
 * TCOA in-charge — are captured on the form and were, until now, visible
 * nowhere afterwards.
 */
export default function HubDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [hub, setHub] = useState<HubDetailType | null>(null);
  const [loading, setLoading] = useState(true);
  const [assets, setAssets] = useState<Machine[]>([]);
  const [assetsLoading, setAssetsLoading] = useState(true);
  /** The "connect an asset" dialog — see the picker below. */
  const [addOpen, setAddOpen] = useState(false);
  const [pool, setPool] = useState<Machine[]>([]);
  const [poolLoading, setPoolLoading] = useState(false);
  const [picked, setPicked] = useState("");
  const [attaching, setAttaching] = useState(false);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    hubApi.get(id)
      .then((res) => setHub(res.data))
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : "Hub not found");
        navigate("/areas");
      })
      .finally(() => setLoading(false));
  }, [id, navigate]);

  /*
   * The equipment kept at this hub, from the inventory itself.
   *
   * The hub form says so out loud — "the equipment kept here is not entered
   * below — every unit already carries its hub, so the hub's inventory is a
   * list it can draw" — and then nothing drew it. Every unit's `hub_id` is
   * already the answer; this is only the asking.
   *
   * Separate from the hub fetch so a slow or failed inventory read leaves the
   * rest of the page working. Assets are the least of what this page is for.
   */
  const loadAssets = useCallback(() => {
    if (!id) return;
    setAssetsLoading(true);
    machineApi.list({ hub_id: String(id), inventory_class: "asset", exclude_on_order: "1", per_page: "all" })
      // `hub_id` is the asset's home hub while a movement is the live physical
      // holder. Do not show a unit as sitting here while its latest movement
      // has it issued to a technician.
      .then((res) => setAssets((res.data ?? []).filter((asset) => asset.status !== "issued" && asset.status !== "scrapped")))
      .catch(() => setAssets([]))
      .finally(() => setAssetsLoading(false));
  }, [id]);

  useEffect(() => { loadAssets(); }, [loadAssets]);

  /*
   * What could be moved here, read only when the dialog is opened.
   *
   * The inventory itself, not a list of its own: `machines.hub_id` IS where a
   * unit is, which is what this page already counts at the top. Connecting an
   * asset to a hub is therefore one write to that column — the same one the
   * inventory form writes — rather than a second table saying the same thing
   * in a way the two screens could disagree about.
   */
  useEffect(() => {
    if (!addOpen) return;
    setPoolLoading(true);
    machineApi.list({ inventory_class: "asset", exclude_on_order: "1", per_page: "all" })
      .then((res) => setPool(res.data ?? []))
      .catch(() => setPool([]))
      .finally(() => setPoolLoading(false));
  }, [addOpen]);

  const hubId = hub?.id ?? 0;

  /* Only a free asset can be added here. Stock belongs on the Stock page, and
     an asset already at another hub must be deliberately reassigned from its
     own record instead of being silently pulled across from this picker. */
  const attachable: ComboOption[] = (pool ?? [])
    .filter((m) => m.inventory_class === "asset" && !m.hub_id && !m.customer_id
      && m.status === "in_stock")
    .map((m) => ({
      value: String(m.id),
      label: m.name?.trim() || m.item_type?.trim() || [m.make, m.model].filter(Boolean).join(" ").trim() || m.machine_id,
      hint: m.serial_no || m.machine_id,
      meta: [m.machine_id, [m.make, m.model].filter(Boolean).join(" ").trim(), "unassigned"]
        .filter(Boolean).join(" · ") || null,
      badge: "asset",
    }));

  const attach = async () => {
    if (!picked || !hubId) return;
    setAttaching(true);
    try {
      await machineApi.assignHub(picked, hubId, true);
      toast.success("Asset added to this hub");
      setAddOpen(false);
      setPicked("");
      loadAssets();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not connect that asset");
    } finally {
      setAttaching(false);
    }
  };

  const assetTotal = assets.length;
  const underRepair = assets.filter((asset) => asset.status === "under_repair").length;

  const operators   = hub?.operators ?? [];
  const technicians = hub?.technicians ?? [];
  const assetPage = useCardPagedRows(assets);
  const technicianPage = useCardPagedRows(technicians);
  const operatorPage = useCardPagedRows(operators);

  if (loading) return <PageLoadingSkeleton />;
  if (!hub) return null;

  return (
    <RecordDetailPage className="hub-detail-page">
      {/* A hub IS a place, so the header spends its best space on a picture of
          that place — run to the card's own edge, with the coverage ring drawn
          to scale on it — rather than on two coordinate numbers nobody can
          read. The people and money facts sit a card below, as reference. */}
      <RecordProfileHeader
        backTo="/areas"
        backLabel="Hubs"
        crumb={hub.hub_code || `Hub ${hub.id}`}
        icon={Building2}
        eyebrow={hub.hub_code}
        status={<StatusPill status={hub.status} />}
        title={hub.name}
        subtitle={
          <>
            <MapPin className="h-3.5 w-3.5" aria-hidden />
            <span>{dash(hub.area)}</span>
            <span aria-hidden>·</span>
            {/* Widest thing on record wins: a hub with no taluk or district
                still sits in a state, and "Tamil Nadu" beats "not recorded". */}
            <span>
              {[hub.taluk, hub.district, hub.state].filter(Boolean).join(", ") || "District not recorded"}
            </span>
          </>
        }
        asideBleed
        aside={
          <MapThumbnail
            latitude={hub.latitude}
            longitude={hub.longitude}
            radiusKm={hub.radius_km}
            label={hub.name}
            caption={`${hub.radius_km} km radius`}
            className="h-full min-h-[10rem] lg:min-h-[12rem]"
          />
        }
        actions={
          <Button size="sm" onClick={() => navigate(`/areas/${hub.id}/edit`)}>
            <Pencil className="h-4 w-4" /> Edit Hub
          </Button>
        }
      />

      {/* Four different subjects rather than four of the same, so each takes
          the whole card rather than only its icon chip. */}
      <div className="hub-detail-summary grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard title="Operators"   value={String(operators.length)}   subtitle="Attached to this hub" icon={Radio}  accent="sky" />
        <StatCard title="Customers"   value={String(hub.customer_count)} subtitle="Inside its coverage"  icon={Users}  accent="emerald" />
        <StatCard title="Technicians" value={String(technicians.length)} subtitle="Posted here"          icon={Wrench} accent="violet" />
        <StatCard title="Coverage radius" value={`${hub.radius_km} km`}  subtitle="Radius"               icon={MapPin} accent="amber" />
      </div>

      {/* Two columns of equal weight with their tops aligned: the record's own
          facts down the left, everything attached to the hub — the building,
          its stock, its people — down the right. */}
      <div className="hub-detail-layout grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
        <SectionCard title="Hub details" className="hub-details-panel">
          <DetailFieldGrid cols={3}>
            <InlineField label="Hub code"  value={hub.hub_code} />
            <InlineField label="Name"      value={hub.name} />
            <InlineField label="Area"      value={hub.area} />
            <InlineField label="Taluk"     value={hub.taluk} />
            <InlineField label="District"  value={hub.district} />
            <InlineField label="State"     value={hub.state} />
            <InlineField label="Address"   value={hub.address} />
            <InlineField label="Coordinates" display={coords(hub.latitude, hub.longitude, 5)} />
            <InlineField label="Coverage radius" display={`${hub.radius_km} km`} />
            {/* The technician named on the hub itself. It was captured by the
                form and shown nowhere afterwards, so choosing one while
                creating a hub looked like it had not saved. */}
            <InlineField label="Technician" value={hub.technician_name ?? ""} />
            <InlineField label="Status"    display={<StatusPill status={hub.status} />} />
          </DetailFieldGrid>
        </SectionCard>

        <SectionCard title="Premises" subtitle="The building, and what it costs" className="hub-premises-panel">
          <DetailFieldGrid>
            <InlineField label="EB service number" value={hub.eb_service_number} />
            <InlineField label="Hub phone"    value={hub.phone} />
            <InlineField label="Monthly rent" display={hub.rent_amount ? inr(hub.rent_amount) : "—"} />
            <InlineField label="Rent due on"  display={hub.rent_due_day ? `Day ${hub.rent_due_day}` : "—"} />
            <InlineField label="Landlord"     value={hub.landlord_name} />
            <InlineField label="Landlord phone" value={hub.landlord_phone} />
            <InlineField label="Other materials" value={hub.other_materials} />
          </DetailFieldGrid>
        </SectionCard>

        <SectionCard title="Where it is" className="hub-location-panel">
          <DetailFieldGrid cols={3}>
            <InlineField label="Area"     value={hub.area} />
            <InlineField label="Taluk"    value={hub.taluk} />
            <InlineField label="District" value={hub.district} />
            <InlineField label="State"    value={hub.state} />
            <InlineField label="Address"  value={hub.address} />
            {/* Kept even though the header now draws the place: a picture is
                not something you can paste into a handset's GPS. */}
            <InlineField
              label="Coordinates"
              display={coords(hub.latitude, hub.longitude, 5)}
            />
            <InlineField label="Coverage radius" display={`${hub.radius_km} km`} />
          </DetailFieldGrid>
        </SectionCard>

        {/* Stock and staff share a row: both are short lists, and neither
            earns a full column beside a six-field card. */}
        <div className="hub-assets-tech grid grid-cols-1 items-start gap-4">
        <SectionCard
          title="Assets at this hub"
          headerAction={
            <Button type="button" size="sm" onClick={() => setAddOpen(true)}>
              <Plus className="h-4 w-4" /> Add asset
            </Button>
          }
          subtitle={assetsLoading
            ? "Reading the inventory…"
            : assetTotal === 0
              ? "Nothing on the inventory carries this hub"
              : `${assetTotal} asset${assetTotal === 1 ? "" : "s"} physically at this hub`}
        >
          <div className="space-y-2">
            {assetsLoading && Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}

            {!assetsLoading && assets.length === 0 && (
              <p className="text-sm text-muted-foreground py-4 text-center">
                No equipment is recorded against this hub yet
              </p>
            )}

            {!assetsLoading && assetPage.rows.map((asset) => {
              const assetName = asset.name?.trim()
                || asset.item_type?.trim()
                || [asset.make, asset.model].filter(Boolean).join(" ").trim()
                || asset.machine_id;
              return (
              <button
                key={asset.id}
                type="button"
                className="w-full text-left rounded-lg border p-3 hover:bg-muted/30 hover:border-primary/40 transition-colors"
                onClick={() => navigate(`/machines/${asset.id}`)}
              >
                <div className="flex items-center justify-between gap-3">
                  <span className="text-sm font-medium text-card-foreground truncate">{assetName}</span>
                  <Badge className={cn("border capitalize", statusClass(asset.status))}>
                    {humanise(asset.status)}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground mt-1 truncate">
                  {asset.machine_id} · Serial {dash(asset.serial_no)}
                  {[asset.make, asset.model].filter(Boolean).length > 0
                    && ` · ${[asset.make, asset.model].filter(Boolean).join(" ")}`}
                </p>
              </button>
              );
            })}

            {!assetsLoading && assetPage.total > CARD_PAGE_SIZES[0] && (
              <PaginationBar
                page={assetPage.page}
                totalPages={assetPage.totalPages}
                total={assetPage.total}
                onPage={assetPage.setPage}
                perPage={assetPage.size}
                onPerPage={assetPage.setSize}
                sizes={CARD_PAGE_SIZES}
                itemLabel="assets"
              />
            )}

            {!assetsLoading && assetTotal > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full"
                onClick={() => navigate(`/inventory/assets?hub_id=${hub.id}`)}
              >
                <Boxes className="h-4 w-4" />
                Open the full inventory for this hub
                {underRepair > 0 && ` · ${underRepair} under repair`}
              </Button>
            )}
          </div>
        </SectionCard>

        <SectionCard title="Technicians posted here" subtitle={`${technicians.length} on this hub`}>
          <div className="space-y-2">
            {technicians.length === 0 && (
              <p className="text-sm text-muted-foreground py-4 text-center">Nobody posted to this hub</p>
            )}
            {technicianPage.rows.map((t) => (
              <div
                key={t.id}
                className="rounded-lg border p-3 hover:bg-muted/30 transition-colors cursor-pointer"
                onClick={() => navigate(`/employees/${t.id}`)}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-card-foreground truncate">{t.name}</span>
                  <Badge className={cn("border capitalize", statusClass(t.status))}>{humanise(t.status)}</Badge>
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  {humanise(t.staff_role)} · {dash(t.phone)}
                </p>
              </div>
            ))}
            {technicianPage.total > CARD_PAGE_SIZES[0] && (
              <PaginationBar
                page={technicianPage.page}
                totalPages={technicianPage.totalPages}
                total={technicianPage.total}
                onPage={technicianPage.setPage}
                perPage={technicianPage.size}
                onPerPage={technicianPage.setSize}
                sizes={CARD_PAGE_SIZES}
                itemLabel="technicians"
              />
            )}
            {technicians.length > 0 && (
              // The employees list carries roles, hubs and contact details
              // this card has no room for, already narrowed to this hub.
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="w-full"
                onClick={() => navigate(`/employees?hub_id=${hub.id}`)}
              >
                View all technicians <ArrowRight className="h-4 w-4" />
              </Button>
            )}
          </div>
        </SectionCard>
        </div>

        <SectionCard
          title="Operators on this hub"
          className="hub-operators-panel"
          headerAction={
            <span className="text-xs text-muted-foreground">
              {operators.length} operator{operators.length === 1 ? "" : "s"}
            </span>
          }
          bodyPadding=""
        >
          <ScrollableX>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/50">
                  {["Code", "Name", "Area", "Phone", "Status"].map((h) => (
                    <th key={h} className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {operators.length === 0 && <EmptyTableRow colSpan={5} message="No operators on this hub" />}
                {operatorPage.rows.map((o) => (
                  <tr
                    key={o.id}
                    className={ROW_OPEN_CLASS}
                    {...rowOpenProps(() => navigate(`/operators/${o.id}`))}
                  >
                    <td className="py-3 px-4 font-medium text-card-foreground">{o.code || o.operator_code}</td>
                    <td className="py-3 px-4 text-card-foreground">{o.name}</td>
                    <td className="py-3 px-4 text-muted-foreground">{dash(o.area)}</td>
                    <td className="py-3 px-4 text-muted-foreground">{dash(o.phone)}</td>
                    <td className="py-3 px-4">
                      <Badge className={cn("border capitalize", statusClass(o.status))}>{humanise(o.status)}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableX>
          {operatorPage.total > CARD_PAGE_SIZES[0] && (
            <div className="border-t px-4 py-3">
              <PaginationBar
                page={operatorPage.page}
                totalPages={operatorPage.totalPages}
                total={operatorPage.total}
                onPage={operatorPage.setPage}
                perPage={operatorPage.size}
                onPerPage={operatorPage.setSize}
                sizes={CARD_PAGE_SIZES}
                itemLabel="operators"
              />
            </div>
          )}
          {operators.length > 0 && (
            // The operator list carries the columns this preview has no room
            // for, already narrowed to this hub.
            <div className="border-t p-2 text-right">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => navigate(`/operators?hub_id=${hub.id}`)}
              >
                View all operators <ArrowRight className="h-4 w-4" />
              </Button>
            </div>
          )}
        </SectionCard>

        <SectionCard
          title="Notes"
          className="hub-notes-panel"
          headerAction={<Button variant="ghost" size="sm" onClick={() => navigate(`/areas/${hub.id}/edit`)}><Pencil className="h-3.5 w-3.5" /> Edit</Button>}
        >
          {hub.notes ? (
            <p className="text-sm text-card-foreground whitespace-pre-line">{hub.notes}</p>
          ) : (
            <p className="text-sm text-muted-foreground">
              Nothing recorded. What the building is for, who to call about it, and anything
              the next person needs to know before they drive out.
            </p>
          )}
        </SectionCard>
      </div>

      <Dialog open={addOpen} onOpenChange={(v) => { if (!attaching) { setAddOpen(v); if (!v) setPicked(""); } }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Add an asset to {hub.name}</DialogTitle>
          </DialogHeader>
          <div className="space-y-1.5">
            <p className="text-sm text-muted-foreground">
              Only unassigned, in-stock assets are shown. Assets at another hub or
              currently held by a technician are not available here.
            </p>
            <RecordCombobox
              value={picked}
              onChange={setPicked}
              options={attachable}
              loading={poolLoading}
              placeholder={poolLoading ? "Reading the inventory…" : "Select an asset"}
              searchPlaceholder="Search by asset name, ID or serial…"
              emptyText={poolLoading ? "Reading the inventory…" : "No unassigned assets are available"}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setAddOpen(false)} disabled={attaching}>
              Cancel
            </Button>
            <Button type="button" onClick={() => void attach()} disabled={!picked || attaching}>
              {attaching
                ? <><Loader2 className="h-4 w-4 animate-spin" /> Connecting…</>
                : <>Add asset</>}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </RecordDetailPage>
  );
}
