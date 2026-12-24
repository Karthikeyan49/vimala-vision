import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Boxes, Building2, CalendarDays, CheckCircle2, Clock, HardDrive, Loader2, Mail, MapPin, PackageMinus, Pencil, Phone, Plus, Ticket as TicketIcon, Timer, UserRound, Wallet, Wrench } from "lucide-react";
import { toast } from "sonner";
import { DetailFieldGrid } from "@/components/DetailFieldGrid";
import { RecordDetailPage } from "@/components/RecordDetailPage";
import { RecordProfileHeader } from "@/components/RecordProfileHeader";
import { InlineField } from "@/components/InlineField";
import { PageLoadingSkeleton } from "@/components/PageLoadingSkeleton";
import { SectionCard } from "@/components/SectionCard";
import { StatCard } from "@/components/StatCard";
import { EntityDocumentsPanel } from "@/components/EntityDocumentsPanel";
import { EntityPhotoMark } from "@/components/EntityPhotoMark";
import { SegmentedTabs, type SegmentedTab } from "@/components/SegmentedTabs";
import { PaginationBar } from "@/components/PaginationBar";
import { RecordCombobox, type ComboOption } from "@/components/RecordCombobox";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useCardPagedRows } from "@/hooks/usePagedRows";
import { documentApi } from "@/lib/api/mptv/documents";
import { prepareEntityDocument } from "@/lib/entityDocumentFile";
import { employeeApi } from "@/lib/api/mptv/employees";
import { machineApi, machineMovementApi } from "@/lib/api/mptv/machines";
import { leaveApi, type LeaveRequest } from "@/lib/api/leave";
import { dash, formatDate, formatDateTime, humanise, inr, maskAadhaar, statusClass, STAFF_ROLE_LABELS } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import { CARD_PAGE_SIZES } from "@/types/mptv/common";
import type { OperatorDocuments } from "@/types/mptv/documents";
import type { EmployeeDetail as EmployeeDetailType } from "@/types/mptv/employees";
import type { Machine } from "@/types/mptv/machines";

/**
 * Employee detail — req.md §3.
 *
 * Salary terms, workload and what this person is currently holding, on one
 * page. The last of those is the reason it exists: machines issued and not
 * returned are tracked per movement, so "who has our kit" could only be
 * answered by reading a ledger and doing the subtraction by eye.
 */
/**
 * The panels of this record, as tabs.
 *
 * Everything below the header used to be stacked in one long two-column scroll:
 * person, statutory, bank, machines held, van stock, operators, documents. Nine
 * cards deep, the answer to "what is their PAN" was three screens below the
 * answer to "what have they got of ours", and nobody could see at a glance that
 * either existed. The same cards, addressed by name.
 */
/*
 * Work and Leave are gone from here.
 *
 * Work held the kit signed out to a technician, stock still on their van, the
 * operators they had served and their notes. Every one of those is answered
 * better somewhere it is answered for EVERYBODY — Inventory → Assets filtered
 * to issued, the stock-issue ledger, the ticket list by technician — and the
 * one piece with nowhere else to live, the notes, has moved onto Person, which
 * is what a note about somebody is.
 *
 * Leave held an entitlement editor. The Leave Register is where leave is read
 * and decided, and two screens that both write `hr_leave_balances` is how they
 * start disagreeing. What is left here is the QUESTION this page is opened
 * with — how much time has this person actually taken — which is Permission.
 */
type DetailTab = "permission" | "hubs" | "assets" | "person" | "documents";


/**
 * Time off actually taken — permissions in hours, leave in days, one year.
 *
 * ## The two things this counts, and why they are not one thing
 *
 * A PERMISSION is hours: a few hours excused on a day the person otherwise
 * worked, spending no leave quota. LEAVE is whole days against a quota. They
 * are stored in the same table and separated by `duration_unit`, which is
 * exactly why they have to be added up separately — summing them would produce
 * a figure in no unit at all.
 *
 * ## Only what was approved
 *
 * A request that was submitted and never decided is not time off; a rejected
 * one certainly is not. Both are still listed below, because "why does the
 * total look low" is usually answered by a pending row — but neither is
 * counted, and the badge on each row says which is which.
 */
function EmployeeTimeOffPanel({ employeeKey }: { employeeKey: string }) {
  const thisYear = new Date().getFullYear();
  const [year, setYear]       = useState(thisYear);
  const [rows, setRows]       = useState<LeaveRequest[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    // A calendar year of one person's requests. The server filters by date and
    // employee, so the year picker is a fetch and not a client-side sieve —
    // somebody five years in is not worth loading in full to show one year.
    leaveApi.requests({ employeeId: employeeKey, from: `${year}-01-01`, to: `${year}-12-31` })
      .then((r) => { if (alive) setRows(r); })
      .catch((err) => toast.error(err instanceof Error ? err.message : "Could not load time off"))
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [employeeKey, year]);

  const approved = rows.filter((r) => r.status === "approved");
  const permissionHours = approved
    .filter((r) => r.duration_unit === "hour")
    .reduce((sum, r) => sum + Number(r.requested_hours ?? 0), 0);
  const permissionCount = approved.filter((r) => r.duration_unit === "hour").length;
  const leaveDays = approved
    .filter((r) => r.duration_unit !== "hour")
    .reduce((sum, r) => sum + Number(r.requested_days ?? 0), 0);
  const leaveCount = approved.filter((r) => r.duration_unit !== "hour").length;
  const pending = rows.filter((r) => r.status === "submitted").length;

  const years = Array.from({ length: 5 }, (_, i) => thisYear - i);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-card-foreground">Time off in {year}</h2>
          <p className="text-sm text-muted-foreground mt-0.5">
            Permission is counted in hours and leave in days — they are different
            things and are never added together.
          </p>
        </div>
        <div className="w-40">
          <Label htmlFor="timeoff-year" className="text-xs text-muted-foreground">Year</Label>
          <Select value={String(year)} onValueChange={(v) => setYear(Number(v))}>
            <SelectTrigger id="timeoff-year" aria-label="Leave year"><SelectValue /></SelectTrigger>
            <SelectContent>
              {years.map((y) => <SelectItem key={y} value={String(y)}>{y}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <StatCard
          title="Permission taken"
          value={loading ? "…" : `${permissionHours.toFixed(2)} h`}
          subtitle={`${permissionCount} approved request${permissionCount === 1 ? "" : "s"}`}
          icon={Clock}
        />
        <StatCard
          title="Leave taken"
          value={loading ? "…" : `${leaveDays.toFixed(2)} d`}
          subtitle={`${leaveCount} approved request${leaveCount === 1 ? "" : "s"}`}
          icon={CalendarDays}
        />
        <StatCard
          title="Awaiting a decision"
          value={loading ? "…" : String(pending)}
          subtitle={pending > 0 ? "not counted above" : "nothing outstanding"}
          icon={Loader2}
          subtitleColor={pending > 0 ? "primary" : "muted"}
        />
      </div>

      <SectionCard title="Every request in this year" subtitle="Newest first. Approved rows are the ones counted above.">
        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                {["Dates", "Kind", "Type", "Amount", "Status", "Decided by"].map((h) => (
                  <th key={h} className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading && Array.from({ length: 4 }).map((_, i) => (
                <tr key={i} className="border-b">
                  {Array.from({ length: 6 }).map((__, j) => (
                    <td key={j} className="px-4 py-3"><Skeleton className="h-4 w-20" /></td>
                  ))}
                </tr>
              ))}
              {!loading && rows.length === 0 && (
                <EmptyTableRow colSpan={6} message={`Nothing was taken or asked for in ${year}`} />
              )}
              {!loading && rows.map((r) => (
                <tr key={r.leave_request_id} className="border-b transition-colors hover:bg-muted/30">
                  <td className="px-4 py-3 tabular-nums text-card-foreground whitespace-nowrap">
                    {formatDate(r.start_date)}
                    {r.end_date !== r.start_date && ` → ${formatDate(r.end_date)}`}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {r.duration_unit === "hour" ? "Permission" : "Leave"}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">{dash(r.leave_type_name)}</td>
                  <td className="px-4 py-3 tabular-nums text-card-foreground whitespace-nowrap">
                    {r.duration_unit === "hour"
                      ? `${Number(r.requested_hours ?? 0).toFixed(2)} h`
                      : `${Number(r.requested_days ?? 0).toFixed(2)} d`}
                  </td>
                  <td className="px-4 py-3">
                    <Badge className={cn("border capitalize", statusClass(r.status))}>{humanise(r.status)}</Badge>
                  </td>
                  {/* Who signed it off. An approval with no name behind it is
                      the thing nobody can follow up on months later. */}
                  <td className="px-4 py-3 text-muted-foreground">
                    {r.status === "approved" ? dash(r.approved_by_name)
                      : r.status === "rejected" ? dash(r.rejected_by_name)
                        : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableX>
      </SectionCard>
    </div>
  );
}

export default function EmployeeDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [employee, setEmployee] = useState<EmployeeDetailType | null>(null);
  const [loading, setLoading]   = useState(true);
  const [tab, setTab] = useState<DetailTab>("person");
  const [assetOpen, setAssetOpen] = useState(false);
  const [assetPool, setAssetPool] = useState<Machine[]>([]);
  const [assetPoolLoading, setAssetPoolLoading] = useState(false);
  const [assetId, setAssetId] = useState("");
  const [assetPurpose, setAssetPurpose] = useState("");
  const [assigningAsset, setAssigningAsset] = useState(false);

  const loadEmployee = useCallback(() => {
    if (!id) return;
    setLoading(true);
    employeeApi.get(id)
      .then((res) => setEmployee(res.data))
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : "Employee not found");
        navigate("/employees");
      })
      .finally(() => setLoading(false));
  }, [id, navigate]);

  useEffect(() => { loadEmployee(); }, [loadEmployee]);

  /*
   * The photograph in the header.
   *
   * What the documents panel last reported as filed — loaded here too, because
   * the panel only mounts when its tab is opened and the header is on screen
   * from the first moment. The newest `employee_photo` is the one shown.
   */
  const [filed, setFiled] = useState<OperatorDocuments | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const employeeId = employee?.id ?? null;
  const photoId = filed?.documents.find((d) => d.category === "employee_photo")?.attachment_id ?? null;

  useEffect(() => {
    if (!employeeId) { setFiled(null); return; }
    let dead = false;
    documentApi.entityDocs("employees", employeeId)
      .then((res) => { if (!dead) setFiled(res.data); })
      .catch(() => { if (!dead) setFiled(null); });
    return () => { dead = true; };
  }, [employeeId]);

  // The photo sits behind the bearer token, so it cannot be an <img src> of the
  // API URL: it is fetched with the token and shown from an object URL, revoked
  // when the photo changes or the page goes away.
  useEffect(() => {
    if (!employeeId || !photoId) { setPhotoUrl(null); return; }
    let dead = false;
    let made: string | null = null;
    documentApi.entityDocBlob("employees", employeeId, photoId)
      .then((url) => { if (dead) URL.revokeObjectURL(url); else { made = url; setPhotoUrl(url); } })
      .catch(() => { if (!dead) setPhotoUrl(null); });
    return () => { dead = true; if (made) URL.revokeObjectURL(made); };
  }, [employeeId, photoId]);

  const changePhoto = async (picked: File) => {
    if (!employeeId) return;
    setPhotoBusy(true);
    try {
      const prepared = await prepareEntityDocument("employee_photo", picked);
      if ("error" in prepared) {
        toast.error(prepared.error);
        return;
      }
      const res = await documentApi.uploadEntityDoc("employees", employeeId, "employee_photo", prepared.file);
      setFiled(res.data);
      toast.success("Photo updated");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not upload the photo");
    } finally {
      setPhotoBusy(false);
    }
  };

  // Load the allocation pool only when it is needed. Status is a server-kept
  // cache of the movement ledger, so `in_stock` excludes anything another
  // technician already holds without downloading the whole movement history.
  useEffect(() => {
    if (!assetOpen) return;
    setAssetPoolLoading(true);
    machineApi.list({ inventory_class: "asset", exclude_on_order: "1", per_page: "all" })
      .then((response) => setAssetPool(response.data ?? []))
      .catch(() => setAssetPool([]))
      .finally(() => setAssetPoolLoading(false));
  }, [assetOpen]);

  const machinesOut = employee?.machines_out ?? [];
  const heldAssetPage = useCardPagedRows(machinesOut);

  const assignableAssets = assetPool.filter((asset) =>
    asset.inventory_class === "asset"
    && asset.status === "in_stock"
    && !asset.customer_id,
  );
  const assetOptions: ComboOption[] = assignableAssets.map((asset) => ({
    value: String(asset.id),
    label: asset.name?.trim()
      || asset.item_type?.trim()
      || [asset.make, asset.model].filter(Boolean).join(" ").trim()
      || asset.machine_id,
    hint: asset.serial_no || asset.machine_id,
    meta: [asset.machine_id, asset.hub_name ? `from ${asset.hub_name}` : "unassigned"]
      .filter(Boolean).join(" · "),
  }));

  const assignAsset = async () => {
    if (!employee || !assetId) return;
    setAssigningAsset(true);
    try {
      await machineMovementApi.create({
        machine_id: Number(assetId),
        employee_id: employee.id,
        direction: "out",
        purpose: assetPurpose.trim() || undefined,
      });
      toast.success("Asset issued to this technician");
      setAssetOpen(false);
      setAssetId("");
      setAssetPurpose("");
      loadEmployee();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not issue the asset");
    } finally {
      setAssigningAsset(false);
    }
  };

  if (loading) return <PageLoadingSkeleton />;
  if (!employee) return null;

  const fieldWork   = employee.field_work;

  /*
   * Which hubs this person covers.
   *
   * Only a field technician can hold more than one, and only they get a Hubs
   * tab — for everybody else it would be a tab containing a single line that
   * the Person panel already says. `hubs` is absent when talking to an older
   * server, so the primary hub stands in and the page still reads.
   */
  const hubs = employee.hubs ?? [];
  const isTechnician = employee.staff_role === "field_technician";
  const showHubsTab  = isTechnician && hubs.length > 0;
  const primaryHub   = hubs.find((h) => h.primary)?.name ?? employee.hub_name ?? "";
  // "Walajah +2 more" — the extra hubs exist whether or not the header has room
  // to name them, and a page that shows only the first is a page that lies.
  const hubSummary = hubs.length > 1
    ? `${primaryHub} +${hubs.length - 1} more`
    : (primaryHub || "—");

  const TABS: Array<SegmentedTab<DetailTab>> = [
    // Person leads, because opening a staff record is asking who they are.
    { value: "person", label: "Person" },
    { value: "permission", label: "Permission" },
    ...(showHubsTab ? [{ value: "hubs" as DetailTab, label: "Hubs", count: hubs.length }] : []),
    ...(isTechnician ? [{ value: "assets" as DetailTab, label: "Assets held", count: machinesOut.length }] : []),
    { value: "documents", label: "Documents" },
  ];

  return (
    <RecordDetailPage>
      {/* What you need before you can reach this person or work out where
          they are posted. The rest of the record is a card below. */}
      <RecordProfileHeader
        backTo="/employees"
        backLabel="Employees"
        crumb={employee.name}
        icon={UserRound}
        mark={
          <EntityPhotoMark
            url={photoUrl}
            name={employee.name}
            icon={UserRound}
            busy={photoBusy}
            onPick={(file) => { void changePhoto(file); }}
          />
        }
        status={
          <Badge className={cn("border capitalize", statusClass(employee.status))}>
            {humanise(employee.status)}
          </Badge>
        }
        title={employee.name}
        subtitle={
          <>
            <Building2 className="h-3.5 w-3.5" aria-hidden />
            <span>{employee.role_label ?? STAFF_ROLE_LABELS[employee.staff_role] ?? humanise(employee.staff_role)}</span>
            <span aria-hidden>·</span>
            {/* Every hub, not just the first — see hubSummary. */}
            <span>{hubSummary}</span>
          </>
        }
        facts={[
          {
            icon: Phone, label: "Phone", value: employee.phone,
            href: employee.phone ? `tel:${employee.phone}` : undefined,
          },
          {
            icon: Mail, label: "Email", value: employee.email ?? "",
            href: employee.email ? `mailto:${employee.email}` : undefined,
          },
          // The Hub tile is gone. It named ONE hub beside a subtitle that now
          // names all of them, so on a technician covering three it was the
          // only thing on the page still claiming there was one — read as a
          // contradiction rather than as a summary. The hubs live in their own
          // tab, in full.
          { icon: Wrench, label: "Designation", value: employee.designation ?? "" },
        ]}
        actions={
          <Button size="sm" onClick={() => navigate(`/employees/${employee.id}/edit`)}>
            <Pencil className="h-4 w-4" /> Edit Staff Member
          </Button>
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard surface="tint" accent="sky"
          title="Open tickets"
          value={String(employee.open_tickets)}
          subtitle="assigned and unresolved"
          icon={TicketIcon}
          subtitleColor={employee.open_tickets > 0 ? "primary" : "muted"}
        />
        <StatCard surface="tint" accent="violet"
          title="Resolved" value={String(employee.resolved_tickets)} subtitle="all time" icon={CheckCircle2} />
        <StatCard surface="tint" accent="emerald"
          title="Assets held"
          value={String(machinesOut.length)}
          subtitle={machinesOut.length ? "signed out, so out of store" : "nothing signed out"}
          icon={HardDrive}
          subtitleColor={machinesOut.length > 0 ? "primary" : "muted"}
        />
        <StatCard surface="tint" accent="amber"
          title="Bank on file" value={employee.bank_account_no ? "Yes" : "No"}
                  subtitle={employee.bank_name || "no account recorded"}
                  icon={Wallet} subtitleColor="muted" />
      </div>

      {/* The technician half of the page.

          Everything above says who this person IS. For somebody in the field
          the question people actually arrive with is how they are working —
          what is still on their van, what they have used this month, how long
          their jobs take. All three already existed in three ledgers and none
          of them was on a screen. Shown only when there is something to show,
          so an office employee's page is not padded with four dashes. */}
      {fieldWork && (fieldWork.visits_30d > 0 || fieldWork.stock_outstanding.length > 0
                     || fieldWork.materials_30d.lines > 0 || fieldWork.avg_fix_hours !== null
                     || fieldWork.operators_served.length > 0) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard title="Average fix time"
                    value={fieldWork.avg_fix_hours !== null ? `${fieldWork.avg_fix_hours} h` : "—"}
                    subtitle="raised to resolved, all time"
                    icon={Timer} accent="violet" subtitleColor="muted" />
          <StatCard title="Jobs in 30 days"
                    value={String(fieldWork.visits_30d)}
                    subtitle="tickets they resolved"
                    icon={CheckCircle2} accent="emerald"
                    subtitleColor={fieldWork.visits_30d > 0 ? "primary" : "muted"} />
          <StatCard title="Stock on their van"
                    value={String(fieldWork.stock_outstanding.length)}
                    subtitle={fieldWork.stock_outstanding.length
                      ? "items drawn and not accounted for"
                      : "nothing outstanding"}
                    icon={PackageMinus} accent="amber"
                    subtitleColor={fieldWork.stock_outstanding.length ? "primary" : "muted"} />
          <StatCard title="Material used"
                    value={inr(fieldWork.materials_30d.value)}
                    subtitle={`${fieldWork.materials_30d.lines} approved line${fieldWork.materials_30d.lines === 1 ? "" : "s"} in 30 days`}
                    icon={Boxes} accent="teal"
                    subtitleColor={fieldWork.materials_30d.lines ? "primary" : "muted"} />
        </div>
      )}

      {/* One record, addressed by name.

          The nine cards below used to be one long two-column scroll: person,
          statutory, bank, machines, van stock, operators, documents. Reading a
          PAN meant scrolling past what the person was holding, and neither was
          visible from the other. Nothing is hidden that was not hidden before —
          it was all below the fold anyway — but now the page says what it has.

          Work leads, because "what are they doing and what have they got of
          ours" is why somebody opens a staff record; the statutory detail is
          filed once and read rarely. */}
      <SegmentedTabs<DetailTab> tabs={TABS} value={tab} onChange={setTab} />

      {tab === "hubs" && (
        <SectionCard
          title="Hubs covered"
          subtitle={hubs.length === 1
            ? "The hub this technician works out of"
            : `${hubs.length} hubs — jobs from any of them reach this technician`}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {hubs.map((hub) => (
              <button
                key={hub.id}
                type="button"
                onClick={() => navigate(`/areas/${hub.id}`)}
                className="flex items-start gap-3 rounded-lg border p-3 text-left transition-colors hover:bg-muted/40"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <MapPin className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-card-foreground">{hub.name}</span>
                    {/* Which one every other screen means by "their hub" — the
                        one the header names before the "+2 more". */}
                    {hub.primary && (
                      <Badge className="border bg-primary/10 text-primary border-primary/20">Primary</Badge>
                    )}
                    {hub.status && hub.status !== "active" && (
                      <Badge className={cn("border capitalize", statusClass(hub.status))}>
                        {humanise(hub.status)}
                      </Badge>
                    )}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    {[hub.hub_code, hub.area].filter(Boolean).join(" · ") || "—"}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </SectionCard>
      )}

      {tab === "assets" && isTechnician && (
        <SectionCard
          title="Assets held by this technician"
          subtitle={machinesOut.length
            ? `${machinesOut.length} asset${machinesOut.length === 1 ? " is" : "s are"} currently signed out`
            : "No assets are currently signed out to this technician"}
          headerAction={
            <Button type="button" size="sm" onClick={() => setAssetOpen(true)}>
              <Plus className="h-4 w-4" /> Assign asset
            </Button>
          }
          bodyPadding=""
        >
          <ScrollableX>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/50">
                  {["Asset ID", "Asset name", "Serial number", "Home hub", "Issued", "Purpose"].map((heading) => (
                    <th key={heading} className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-muted-foreground">
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {machinesOut.length === 0 && <EmptyTableRow colSpan={6} message="No assets held" />}
                {heldAssetPage.rows.map((asset) => (
                  <tr
                    key={asset.id}
                    className="border-b cursor-pointer transition-colors hover:bg-muted/30"
                    onClick={() => navigate(`/machines/${asset.machine_id}`)}
                  >
                    <td className="px-4 py-3 font-medium text-card-foreground whitespace-nowrap">{asset.machine_code}</td>
                    <td className="px-4 py-3 text-card-foreground">
                      {asset.asset_name?.trim()
                        || [asset.make, asset.model].filter(Boolean).join(" ").trim()
                        || asset.machine_code}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">{dash(asset.serial_no)}</td>
                    <td className="px-4 py-3 text-muted-foreground">{dash(asset.hub_name)}</td>
                    <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">{formatDateTime(asset.moved_at)}</td>
                    <td className="px-4 py-3 text-muted-foreground">{dash(asset.purpose)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableX>
          {heldAssetPage.total > CARD_PAGE_SIZES[0] && (
            <div className="border-t px-4 py-3">
              <PaginationBar
                page={heldAssetPage.page}
                totalPages={heldAssetPage.totalPages}
                total={heldAssetPage.total}
                onPage={heldAssetPage.setPage}
                perPage={heldAssetPage.size}
                onPerPage={heldAssetPage.setSize}
                sizes={CARD_PAGE_SIZES}
                itemLabel="assets"
              />
            </div>
          )}
        </SectionCard>
      )}

      {tab === "person" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <SectionCard title="Person">
            <DetailFieldGrid>
              <InlineField label="Name"        value={employee.name} />
              <InlineField label="Email"       value={employee.email} />
              <InlineField label="Phone"       value={employee.phone} />
              <InlineField label="Designation" value={employee.designation} />
              <InlineField label="Department"  value={employee.department} />
              <InlineField label="Staff role"  display={employee.role_label ?? STAFF_ROLE_LABELS[employee.staff_role] ?? humanise(employee.staff_role)} />
              <InlineField label="Hub"         display={hubSummary} />
              <InlineField label="Date of joining" display={employee.date_of_joining ?? "—"} />
              <InlineField label="Status"      display={humanise(employee.status)} />
              <InlineField label="Login account" display={employee.user_id ? `User #${employee.user_id}` : "No login"} />
              <InlineField label="Added"       display={formatDateTime(employee.created_at)} />
            </DetailFieldGrid>
          </SectionCard>

          <SectionCard title="Personal and statutory">
            <DetailFieldGrid>
              <InlineField label="Date of birth" display={employee.date_of_birth ? formatDate(employee.date_of_birth) : "—"} />
              <InlineField label="Blood group" display={dash(employee.blood_group)} />
              <InlineField label="PAN"     value={employee.pan_no} />
              {/* Masked here, as it is everywhere except the edit form, which
                  needs the real value to save it back unchanged. */}
              <InlineField label="Aadhaar" display={maskAadhaar(employee.aadhaar_no)} />
              <InlineField label="EPF number" value={employee.epf_no} />
              <InlineField label="Address" display={dash(employee.address)} />
            </DetailFieldGrid>
          </SectionCard>

          <SectionCard title="Bank account" subtitle="Where this person is paid">
            <DetailFieldGrid>
              <InlineField label="Bank"    value={employee.bank_name} />
              <InlineField label="Account" value={employee.bank_account_no} />
              <InlineField label="IFSC"    value={employee.bank_ifsc} />
              <InlineField label="Account holder" value={employee.bank_account_name || employee.name} />
            </DetailFieldGrid>
          </SectionCard>

          {/* Came across with the Work tab. A note on a staff record is about
              the person, not about the kit they are carrying. */}
          {employee.notes && (
            <SectionCard title="Notes">
              <p className="text-sm text-card-foreground whitespace-pre-line">{employee.notes}</p>
            </SectionCard>
          )}
        </div>
      )}

      {tab === "permission" && (
        <EmployeeTimeOffPanel employeeKey={String(employee.id)} />
      )}

      {tab === "documents" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <EntityDocumentsPanel
            entity="employees"
            id={employee.id}
            title="Documents"
            description="Aadhaar and PAN are required. A photograph and a certificate are optional."
            onDocsChange={setFiled}
          />
        </div>
      )}

      {isTechnician && (
        <Dialog open={assetOpen} onOpenChange={(open) => {
          if (assigningAsset) return;
          setAssetOpen(open);
          if (!open) { setAssetId(""); setAssetPurpose(""); }
        }}>
          <DialogContent className="sm:max-w-lg" onInteractOutside={(event) => event.preventDefault()}>
            <DialogHeader>
              <DialogTitle>Assign an asset to {employee.name}</DialogTitle>
            </DialogHeader>
            <div className="space-y-4 py-2">
              <div className="space-y-1.5">
                <Label htmlFor="employee-asset">Asset</Label>
                <RecordCombobox
                  id="employee-asset"
                  value={assetId}
                  onChange={setAssetId}
                  options={assetOptions}
                  loading={assetPoolLoading}
                  placeholder={assetPoolLoading ? "Reading available assets…" : "Choose an available asset"}
                  searchPlaceholder="Search asset name, ID or serial…"
                  emptyText={assetPoolLoading ? "Reading available assets…" : "No assets are available to issue"}
                />
                <p className="text-xs text-muted-foreground">
                  Assets already held by another technician are excluded. The movement ledger will mark the selected asset as issued.
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="employee-asset-purpose">Purpose</Label>
                <Input
                  id="employee-asset-purpose"
                  value={assetPurpose}
                  onChange={(event) => setAssetPurpose(event.target.value)}
                  placeholder="Install, repair visit… (optional)"
                />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={assigningAsset} onClick={() => setAssetOpen(false)}>
                Cancel
              </Button>
              <Button type="button" disabled={!assetId || assigningAsset} onClick={() => void assignAsset()}>
                {assigningAsset
                  ? <><Loader2 className="h-4 w-4 animate-spin" /> Assigning…</>
                  : <>Assign asset</>}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </RecordDetailPage>
  );
}
