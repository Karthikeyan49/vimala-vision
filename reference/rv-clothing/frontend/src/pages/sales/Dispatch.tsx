import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { dispatchNextStep } from "@/lib/nextSteps";
import { useEffect, useState, type ReactNode } from "react";
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, CheckCircle2, ClipboardCheck, FileText, GraduationCap, Package, PackageCheck, Pencil, Printer, RotateCcw, Truck, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormSummary } from "@/components/erp/FormSections";
import { Pipeline, type Step } from "@/components/erp/Pipeline";
import { Checks, DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { LocationSelect, PartyPicker } from "@/components/erp/Pickers";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { ListExport } from "@/components/raymond/ListExport";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { FilterSelect } from "@/components/FilterSelect";
import { ChoiceChips, CodeInput, DateInput, FieldGroup, NumberStepper, SegmentedControl } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { CameraScanButton } from "@/components/scan/CameraScanner";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useRecord } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { EXPORTS } from "@/lib/exportColumns";
import { formatDate, formatDateTime, inr, todayIso } from "@/lib/format";
import { openPrintPreview } from "@/lib/printPreview";
import { statusLabel } from "@/lib/status";
import { byUnit, qty } from "@/lib/units";
import type { CountsSummary } from "@/types/common";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { versionOf } from "@/lib/editVersion";
import { TransportersDialog } from "@/pages/settings/Transporters";
import { CollectionsScreen } from "./Collections";
import { useSalesPageTitle } from "./useSalesPageTitle";

type BarcodeStatus = "barcoded" | "to_barcode" | "not_needed";
type CheckStatus = "not_checked" | "checked" | "short" | "resolved";

interface Row {
  id: number;
  so_no: string;
  customer_name: string;
  school_id?: number | null;
  school_name?: string | null;
  location_name: string;
  location_type?: string;
  status: string;
  check_status?: CheckStatus;
  barcode_status?: BarcodeStatus;
  received_by_name?: string | null;
  checked_by_name?: string | null;
  checked_at?: string | null;
  channel?: string;
  required_date?: string;
  to_pack?: number;
  shipped?: number;
  ordered?: number;
  dispatch_no?: string;
  packed_at?: string;
  created_at?: string;
  dispatch_date?: string | null;
  carrier?: string | null;
  tracking_no?: string | null;
  delivered_at?: string | null;
  invoice_id?: number | null;
  invoice_no?: string | null;
  packed_qty?: number;
  received_qty?: number | null;
  short_qty?: number;
  so_id?: number;
  fulfil_location_id?: number;
}

interface ReturnRow {
  id: number;
  return_no: string;
  source_type: string;
  source_no: string | null;
  customer_name: string | null;
  location_name: string;
  return_date: string;
  reason: string;
  condition_code: string;
  refund_type: string;
  refund_amount: number;
  status: string;
  qty: number;
  credit_note_no: string | null;
}

interface DDetail {
  transporter_id: number | null; transporter_name: string | null; vehicle_no: string | null; lr_no: string | null; lr_date: string | null; distance_km: number | null; ewb_no: string | null; ewb_date: string | null; ewb_warning: string | null;
  id: number;
  dispatch_no: string;
  so_id: number;
  so_no: string;
  channel: string;
  ship_to: string | null;
  customer_name: string;
  customer_mobile: string | null;
  school_id: number | null;
  school_name: string | null;
  location_id: number;
  location_name: string;
  location_type: string;
  status: string;
  check_status: CheckStatus;
  barcode_status: BarcodeStatus;
  received_by_name: string | null;
  checked_by_name: string | null;
  checked_at: string | null;
  check_note: string | null;
  packed_by_name: string | null;
  packed_at: string | null;
  dispatch_date: string | null;
  carrier: string | null;
  tracking_no: string | null;
  delivery_note: string | null;
  delivered_at: string | null;
  delivery_proof: string | null;
  invoice_id: number | null;
  invoice_no: string | null;
  invoice_total: number | null;
  cancel_reason?: string | null;
  cancel_approval?: { id: number; request_no: string; status: string; reason: string | null; decision_note: string | null } | null;
  is_replacement?: boolean;
  replacement_for_dispatch_no?: string | null;
  replacements?: { id: number; dispatch_no: string; status: string }[];
  measured_people?: number;
  lines: {
    shortage_resolved_qty?: number;
    shortage_action?: "credit_note" | "replace" | null;
    shortage_credit_note_no?: string | null;
    shortage_replacement_dispatch_no?: string | null;
    id: number;
    variant_sku: string;
    size: string | null;
    item_name: string;
    uom: string;
    qty: number;
    received_qty: number | null;
    short_qty: number;
    returned_qty: number;
    printed_name: string | null;
  }[];
}

const BARCODE_OPTIONS: { value: BarcodeStatus; label: string; hint?: string }[] = [
  { value: "barcoded", label: "Barcoded", hint: "Garments already carry barcode labels" },
  { value: "to_barcode", label: "Barcode at school", hint: "Labels will be applied at the school" },
  { value: "not_needed", label: "Not needed" },
];

/** SL-03 Dispatch, School Deliveries & Sales Returns — pick & pack from warehouse or unit, school quantity check and returns. */
function DispatchReturnsList() {
  const { can } = useAuth();
  const returns = useServerList<ReturnRow>(listFetcher("/sales-returns"), {
    defaultSort: "date",
    defaultDir: "desc",
    filterKeys: ["status", "party_id"],
  });

  const returnCols: Column<ReturnRow>[] = [
    {
      key: "no",
      label: "Return",
      sortKey: "no",
      render: (r) => (
        <div data-list-cell="">
          <p>
            <strong>{r.return_no}</strong>
            <small>
              {r.source_type === "pos_bill" ? "Counter bill" : "Dispatch"} {r.source_no}
            </small>
          </p>
        </div>
      ),
    },
    { key: "customer", label: "Customer", sortKey: "customer", render: (r) => <>{r.customer_name ?? "Walk-in"}<small className="block text-muted-foreground">{r.location_name}</small></> },
    { key: "date", label: "Date", sortKey: "date", render: (r) => formatDate(r.return_date) },
    { key: "qty", label: "Qty", align: "right", render: (r) => r.qty },
    { key: "reason", label: "Reason", render: (r) => <>{statusLabel(r.reason)}<small className="block text-muted-foreground">{r.condition_code && statusLabel(r.condition_code)}</small></> },
    {
      key: "refund",
      label: "Refund / credit",
      render: (r) => (
        <span>
          {statusLabel(r.refund_type)} {r.refund_amount ? inr(r.refund_amount) : ""}
          <span className="block text-xs text-muted-foreground">{r.credit_note_no}</span>
        </span>
      ),
    },
    { key: "status", label: "Status", render: (r) => <StatusBadge value={r.status} /> },
  ];

  const settle = async (r: ReturnRow, how: "restock" | "write-off") => {
    try {
      const res = await api.post(`/sales-returns/${r.id}/${how}`, {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(res.message ?? "Done");
      returns.reload();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <ListShell
      list={returns}
      columns={returnCols}
      rowHref={(r) => `/sales/dispatch/returns/${r.id}`}
      rowLabel={(r) => r.return_no}
      searchPlaceholder="Search return or customer…"
      itemLabel="returns"
      mainFilter={<PartyPicker role="customers" aria-label="Customer" placeholder="All customers" clearLabel="All customers" create={false}
        value={Number(returns.filters.party_id) || null} onChange={(party) => returns.setFilter("party_id", party ? String(party.id) : "")} />}
      moreFilters={<NativeSelect aria-label="Return status" value={returns.filters.status} onChange={(value) => returns.setFilter("status", value)}
        placeholder="All statuses" options={[
          { value: "quarantined", label: "In quarantine" },
          { value: "restocked", label: "Restocked" },
          { value: "written_off", label: "Written off" },
          { value: "settled", label: "Settled" },
        ]} />}
      rowActions={(r) =>
        r.status === "quarantined" ? (
          <>
            {can(["sales.return", "stock.adjust"]) && (
              <DropdownMenuItem onSelect={() => settle(r, "restock")}>
                <RotateCcw className="h-4 w-4" /> Checked — restock
              </DropdownMenuItem>
            )}
            {can("stock.approve") && (
              <DropdownMenuItem onSelect={() => settle(r, "write-off")}>Write off (damaged)</DropdownMenuItem>
            )}
          </>
        ) : null
      }
    />
  );
}

/** SL-03 Dispatch & Collections — warehouse/unit dispatches (`SL-03`) + counter collection desk (`SL-12`). */
export default function Dispatch() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const canDispatch = can("sales.view");
  const canCollections = can(["pos.use", "sales.view", "sales.dispatch"]);

  const normalizingCollections = params.get("tab") === "collections";
  const showCollections = canCollections && (!canDispatch || params.get("view") === "collections" || normalizingCollections);
  const currentTab = showCollections ? "collections" : params.get("tab") || "ready";

  useSalesPageTitle(location.pathname, showCollections ? "Collection Desk" : currentTab === "returns" ? "Sales Returns" : "Dispatch & Collections");

  // Normalize `/sales/dispatch?tab=collections` so CollectionsPanel's own `?tab=` never collides.
  if (normalizingCollections) {
    const next = new URLSearchParams(params);
    next.delete("tab");
    next.set("view", "collections");
    return <Navigate to={`/sales/dispatch?${next.toString()}`} replace />;
  }

  const pickView = (v: string) => {
    if (v === "collections") {
      setParams({ view: "collections" }, { replace: true });
      return;
    }
    const next = new URLSearchParams();
    if (v && v !== "ready") next.set("tab", v);
    setParams(next, { replace: true });
  };

  return <DispatchHost showCollections={showCollections} currentTab={currentTab} canDispatch={canDispatch} canCollections={canCollections} pickView={pickView} />;
}

function DispatchHost({
  showCollections,
  currentTab,
  canDispatch,
  canCollections,
  pickView,
  counts = {},
}: {
  showCollections: boolean;
  currentTab: string;
  canDispatch: boolean;
  canCollections: boolean;
  pickView: (v: string) => void;
  counts?: Record<string, number>;
}) {
  const tabs = [
    ...(canDispatch
      ? [
          { value: "ready", label: "To pack", count: counts.ready, group: "Dispatch & deliveries" },
          { value: "in_transit", label: "In transit", count: counts.in_transit, group: "Dispatch & deliveries" },
          { value: "delivered", label: "Delivered (to check)", count: counts.delivered, group: "Dispatch & deliveries" },
          { value: "checked", label: "Checked", count: counts.checked, group: "Dispatch & deliveries" },
          { value: "short", label: "Short", count: counts.short, group: "Dispatch & deliveries" },
          { value: "returns", label: "Returns", count: counts.returns, group: "Dispatch & deliveries" },
        ]
      : []),
    ...(canCollections ? [{ value: "collections", label: "Collection desk", group: "Collection desk" }] : []),
  ];
  const topTabs = tabs.length > 1 ? <ListTabs ariaLabel="Dispatch and collections" value={currentTab} onValueChange={pickView} tabs={tabs} /> : null;

  if (showCollections) return <CollectionsScreen topTabs={topTabs} />;
  return <DispatchOrdersScreen pickView={pickView} canCollections={canCollections} />;
}

function DispatchOrdersScreen({
  pickView,
  canCollections,
}: {
  pickView: (v: string) => void;
  canCollections: boolean;
}) {
  const { can } = useAuth();
  const { schools } = useReference();
  const location = useLocation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const urlTab = params.get("tab") || "ready";
  const isReady = urlTab === "ready";
  const list = useServerList<Row, CountsSummary>(listFetcher("/dispatches"), {
    defaultSort: isReady ? "required" : "date",
    defaultDir: isReady ? "asc" : "desc",
    filterKeys: ["tab", "school_id"],
    defaultFilters: { tab: "ready" },
    tabKeys: ["tab"],
  });
  const tab = list.filters.tab || "ready";
  const [transporters, setTransporters] = useState(false);
  const counts = list.summary?.counts ?? {};
  useOpenRedirect((id) => `/sales/dispatch/${id}`);

  useEffect(() => {
    const st = location.state as { packFor?: number } | null;
    if (st?.packFor) navigate(`/sales/dispatch/pack/${st.packFor}`, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state]);

  const schoolFilter = (
    <FilterSelect
      icon={GraduationCap}
      value={list.filters.school_id}
      onChange={(v) => list.setFilter("school_id", v)}
      allLabel="All schools"
      options={schools.map((s) => ({ value: String(s.id), label: s.name }))}
    />
  );

  const readyCols: Column<Row>[] = [
    {
      key: "so",
      label: "Order",
      sortKey: "so_no",
      render: (r) => (
        <div data-list-cell="">
          <p>
            <strong>{r.so_no}</strong>
            <small>{r.channel}</small>
          </p>
        </div>
      ),
    },
    { key: "site", label: "Location", render: (r) => r.location_name },
    {
      key: "customer",
      label: "School / customer",
      sortKey: "school",
      render: (r) => (
        <span>
          {r.school_name ?? r.customer_name}
          {r.school_name && r.customer_name !== r.school_name ? (
            <span className="block text-xs text-muted-foreground">{r.customer_name}</span>
          ) : null}
        </span>
      ),
    },
    { key: "pack", label: "Reserved", align: "right", render: (r) => <strong>{r.to_pack ?? 0}</strong> },
    { key: "shipped", label: "Shipped / ordered", align: "right", render: (r) => `${r.shipped ?? 0} / ${r.ordered ?? 0}` },
    { key: "required", label: "Required by", sortKey: "required", render: (r) => formatDate(r.required_date) },
    { key: "status", label: "Status", render: (r) => <StatusBadge value={r.status} /> },
  ];

  const shipCols: Column<Row>[] = [
    {
      key: "no",
      label: "Dispatch / invoice",
      sortKey: "no",
      render: (r) => (
        <div data-list-cell="">
          <p>
            <strong>{r.dispatch_no}</strong>
            <small>
              {r.so_no}
              {r.invoice_no ? ` · ${r.invoice_no}` : ""}
            </small>
          </p>
        </div>
      ),
    },
    { key: "site", label: "Location", render: (r) => r.location_name },
    {
      key: "customer",
      label: "School / customer",
      sortKey: "school",
      render: (r) => (
        <span>
          {r.school_name ?? r.customer_name}
          {r.school_name && r.customer_name !== r.school_name ? (
            <span className="block text-xs text-muted-foreground">{r.customer_name}</span>
          ) : null}
        </span>
      ),
    },
    {
      key: "packed", minor: true,
      label: "Dispatched / Counted",
      align: "right",
      render: (r) => (
        <span>
          <strong>{r.packed_qty ?? 0}</strong>
          {r.check_status && r.check_status !== "not_checked" ? (
            <span className="block text-xs text-muted-foreground">
              {r.received_qty ?? 0} received
              {r.short_qty ? <span className="font-semibold text-destructive"> · {r.short_qty} short</span> : null}
            </span>
          ) : (
            <span className="block text-xs text-muted-foreground">{formatDateTime(r.packed_at)}</span>
          )}
        </span>
      ),
    },
    {
      key: "date",
      label: "Created",
      sortKey: "date",
      render: (r) => formatDateTime(r.packed_at ?? r.created_at ?? null),
    },
    {
      key: "shipped",
      label: "Shipped / Checked",
      sortKey: "dispatch_date",
      render: (r) => (
        <span>
          {formatDate(r.dispatch_date)}
          {r.checked_by_name ? (
            <span className="block text-xs text-muted-foreground">by {r.checked_by_name}{r.checked_at ? ` · ${formatDate(r.checked_at)}` : ""}</span>
          ) : r.carrier ? (
            <span className="block text-xs text-muted-foreground">{r.carrier}</span>
          ) : null}
        </span>
      ),
    },
    {
      key: "status",
      label: "Status",
      render: (r) => (
        <span className="flex flex-col gap-1">
          {r.check_status && r.check_status !== "not_checked" ? (
            <StatusBadge value={r.check_status} />
          ) : (
            <StatusBadge value={r.status} />
          )}
          <small className="text-muted-foreground">{statusLabel(r.barcode_status ?? "barcoded")}</small>
        </span>
      ),
    },
  ];

  return (
    <Screen
      code="SL-03"
      title="Dispatch & Collections"
      description="Pick and pack from the warehouse, shop or directly from a unit after QC; track school receipt checks, shortages, sales returns and the collection desk."
      actions={<>
        <ListExport spec={EXPORTS.dispatches} list={list}>
          {can(["sales.dispatch", "sales.manage"]) && <DropdownMenuItem onSelect={() => setTransporters(true)}><Truck className="h-4 w-4" /> Transporters…</DropdownMenuItem>}
        </ListExport>
        {can("sales.dispatch") && <Button onClick={() => navigate("/sales/dispatch/pack/new")}><PackageCheck className="h-4 w-4" /> Pick &amp; pack an order</Button>}
      </>}
    >
      {transporters && <TransportersDialog onClose={() => setTransporters(false)} />}
      <div>
        <ListTabs
          ariaLabel="Dispatch and collections"
          value={tab}
          onValueChange={pickView}
          tabs={[
            { value: "ready", label: "To pack", count: counts.ready, group: "Dispatch & deliveries" },
            { value: "in_transit", label: "In transit", count: counts.in_transit, group: "Dispatch & deliveries" },
            { value: "delivered", label: "Delivered (to check)", count: counts.delivered, group: "Dispatch & deliveries" },
            { value: "checked", label: "Checked", count: counts.checked, group: "Dispatch & deliveries" },
            { value: "short", label: "Short", count: counts.short, group: "Dispatch & deliveries" },
            { value: "returns", label: "Returns", count: counts.returns, group: "Dispatch & deliveries" },
            ...(canCollections ? [{ value: "collections", label: "Collection desk", group: "Collection desk" }] : []),
          ]}
        />
        {tab === "ready" && (
          <ListShell
            list={list}
            columns={readyCols}
            searchPlaceholder="Search order, school or customer…"
            rowHref={(r) => `/sales/orders/${r.id}`}
            rowLabel={(r) => r.so_no}
            rowActions={(r) => can("sales.dispatch") ? <DropdownMenuItem asChild>
              <Link to={`/sales/dispatch/pack/${r.id}`}><Package className="h-4 w-4" /> Pick &amp; pack</Link>
            </DropdownMenuItem> : null}
            itemLabel="orders"
            empty="Nothing reserved or waiting to be packed"
            mainFilter={schoolFilter}
          />
        )}
        {(tab === "in_transit" || tab === "delivered" || tab === "checked" || tab === "short") && (
          <ListShell
            list={list}
            columns={shipCols}
            searchPlaceholder="Dispatch, order, school or invoice…"
            rowHref={(r) => `/sales/dispatch/${r.id}`}
            rowLabel={(r) => r.dispatch_no ?? r.so_no}
            rowActions={(r) => <DropdownMenuItem onSelect={() => openPrintPreview(`/print/dispatches/${r.id}`, r.dispatch_no ?? "Challan")}>
              <Printer className="h-4 w-4" /> Print challan
            </DropdownMenuItem>}
            itemLabel="dispatches"
            rowClassName={(r) => (r.check_status === "short" ? "bg-destructive/5" : undefined)}
            mainFilter={schoolFilter}
          />
        )}
        {tab === "returns" && <DispatchReturnsList />}
      </div>
      <Checks
        items={[
          "Finished garments can leave straight from a unit to the school after QC.",
          "School deliveries are counted once with who received and who checked; missing pieces stay recorded as short.",
          "Damaged returned stock is quarantined; refunds and credit notes are never duplicated.",
        ]}
      />
    </Screen>
  );
}

interface PackLine {
  so_line_id: number;
  variant_sku: string;
  variant_barcode: string | null;
  item_name: string;
  size: string | null;
  open_qty: number;
  packable_now: number;
  blocked_reason: string | null;
  piece_tracked: boolean;
  available_pieces: { id: number; code: string; status: string }[];
}

/** SL-03 pick & pack — on its own page (PackFormPage); makes the dispatch and its invoice. */
export function PackDialog({ soId, onClose, onDone }: { soId: number; onClose: () => void; onDone: (dispatchId: number) => void }) {
  const { data: so } = useRecord<{
    so_no: string;
    customer_name: string;
    school_id: number | null;
    fulfil_location_id: number;
    lines: {
      id: number;
      item_name: string;
      size: string | null;
      uom: string;
      qty: number;
      reserved_qty: number;
      dispatched_qty: number;
      printed_name: string | null;
      proof_approved: boolean;
    }[];
  }>("/sales-orders", soId);
  const [loc, setLoc] = useState<number | null>(null);
  const [barcode, setBarcode] = useState<BarcodeStatus>("barcoded");
  const [vals, setVals] = useState<Record<number, string>>({});
  const [codes, setCodes] = useState<Record<number, string[]>>({});
  const [oldest, setOldest] = useState(false);
  const [scan, setScan] = useState("");
  const [ctx, setCtx] = useState<PackLine[]>([]);

  // What is open, what can be packed from the chosen place, what blocks a line, and which coded pieces are there to scan.
  useEffect(() => {
    if (!loc) return;
    let live = true;
    api
      .get<{ lines: PackLine[] }>(`/dispatches/pack-context?so_id=${soId}&location_id=${loc}`)
      .then((r) => live && setCtx(r.data.lines))
      .catch(() => live && setCtx([]));
    return () => {
      live = false;
    };
  }, [soId, loc]);
  const info = (lineId: number) => ctx.find((c) => c.so_line_id === lineId);

  /** A scan: a coded piece joins its line (one more to pack); a size/SKU barcode adds one to its line. */
  const onScan = (raw = scan) => {
    const code = raw.trim().toUpperCase();
    if (!code) return;
    setScan("");
    const byPiece = ctx.find((c) => c.available_pieces.some((p) => p.code.toUpperCase() === code));
    if (byPiece) {
      const have = codes[byPiece.so_line_id] ?? [];
      if (have.includes(code)) return void toast.error(`${code} is already in this pack`);
      const next = [...have, code];
      setCodes({ ...codes, [byPiece.so_line_id]: next });
      setVals({ ...vals, [byPiece.so_line_id]: String(next.length) });
      return;
    }
    const bySku = ctx.find((c) => (c.variant_barcode ?? "").toUpperCase() === code || c.variant_sku.toUpperCase() === code);
    if (!bySku) return void toast.error(`${code} is not on this order, or is not at the pick location`);
    if (bySku.piece_tracked) return void toast.error(`${bySku.item_name} ${bySku.size ?? ""} is packed piece by piece — scan each piece's own barcode, or switch on "Use the oldest pieces"`);
    const now = Number(vals[bySku.so_line_id]) || 0;
    if (now + 1 > bySku.packable_now + 0.0005) return void toast.error(`Only ${bySku.packable_now} can be packed now for ${bySku.item_name} ${bySku.size ?? ""}`);
    setVals({ ...vals, [bySku.so_line_id]: String(now + 1) });
  };

  useEffect(() => {
    if (!so) return;
    setLoc(so.fulfil_location_id);
    setVals(
      Object.fromEntries(
        so.lines.map((l) => [l.id, String(Math.max(0, l.reserved_qty))]),
      ),
    );
  }, [so]);

  useEffect(() => {
    if (!so || !ctx.length) return;
    setVals(
      Object.fromEntries(
        so.lines.map((l) => {
          const c = ctx.find((x) => x.so_line_id === l.id);
          const remaining = Math.max(0, l.qty - l.dispatched_qty);
          const def = c ? (c.blocked_reason ? 0 : Math.min(remaining, Math.max(0, c.packable_now))) : Math.max(0, l.reserved_qty);
          return [l.id, String(def)];
        }),
      ),
    );
  }, [so, ctx]);

  const rows = so?.lines ?? [];
  const packing = (line: typeof rows[number]) => Number(vals[line.id]) || 0;
  const remaining = (line: typeof rows[number]) => Math.max(0, line.qty - line.dispatched_qty - packing(line));

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={so ? `Pick & pack — ${so.so_no}` : "Pick & pack"} confirmSubmit={{ title: (so ? `Pick & pack — ${so.so_no}` : "Pick & pack") + "?", body: "The selected quantities will leave the pick location and an invoice will be created.", confirmLabel: "Pack & invoice" }}
      size="lg"
      submitLabel="Pack & invoice"
      subtitle={so?.customer_name}
      summary={<FormSummary rows={[
        { label: "Still to send", value: byUnit(rows, (line) => Math.max(0, line.qty - line.dispatched_qty), (line) => line.uom) },
        { label: "Left after packing", value: byUnit(rows, remaining, (line) => line.uom) },
        { label: "Packing now", value: byUnit(rows, packing, (line) => line.uom), strong: true },
      ]} />}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post<{ id: number }>(
          "/dispatches",
          {
            so_id: soId,
            location_id: loc,
            barcode_status: barcode,
            assign_oldest_pieces: oldest,
            lines: Object.entries(vals)
              .filter(([, q]) => Number(q) > 0)
              .map(([id, q]) => ({ so_line_id: Number(id), qty: q, ...(codes[Number(id)]?.length ? { piece_codes: codes[Number(id)] } : {}) })),
          },
          { idempotencyKey },
        );
        onDone(r.data.id);
        return r;
      }}
    >
      <FieldGroup title="Packing details" icon={Package}>
        <Field label="Pick location (warehouse, shop or unit)" required>
          <LocationSelect value={loc} onChange={setLoc} types={["warehouse", "shop", "stall", "unit"]} mine />
        </Field>
        <Field label="Barcode status">
          <SegmentedControl value={barcode} onChange={setBarcode} options={BARCODE_OPTIONS} />
        </Field>
        <Field label="Scan to pack" hint="A piece's own barcode, or a size barcode — Enter adds it to the right line">
          <div className="flex min-w-0 items-center gap-2">
            <Input data-own-enter=""
              className="min-w-0 flex-1"
              value={scan}
              onChange={(e) => setScan(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  onScan();
                }
              }}
              placeholder="Scan here"
              autoComplete="off"
            />
            <CameraScanButton onScan={onScan} continuous />
          </div>
        </Field>
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <Switch checked={oldest} onCheckedChange={setOldest} /> Use the oldest pieces for coded lines I do not scan
        </label>
      </FieldGroup>
      <FieldGroup title="Items" cols={1}>
        <MiniTable
          rows={rows}
          columns={[
            {
              label: "Item / size",
              render: (l) => (
                <span>
                  {l.item_name}
                  {l.size ? ` · ${l.size}` : ""}
                  {l.printed_name && (
                    <span className={`block text-xs ${l.proof_approved ? "text-success" : "text-destructive"}`}>
                      “{l.printed_name}” {l.proof_approved ? "proof approved" : "proof NOT approved"}
                    </span>
                  )}
                </span>
              ),
            },
            { label: "Ordered", align: "right", render: (l) => qty(l.qty, l.uom) },
            { label: "Shipped", align: "right", render: (l) => qty(l.dispatched_qty, l.uom) },
            { label: "Reserved", align: "right", render: (l) => qty(l.reserved_qty, l.uom) },
            {
              label: "Can pack here",
              align: "right",
              render: (l) => {
                const c = info(l.id);
                if (!c) return "—";
                return c.blocked_reason ? <span className="text-destructive">{c.blocked_reason}</span> : qty(c.packable_now, l.uom);
              },
            },
            {
              label: "Pack now",
              width: "w-36",
              align: "right",
              render: (l) => (
                <span className="block">
                  <NumberStepper
                    uom={l.uom}
                    min={0}
                    value={vals[l.id] ?? ""}
                    onChange={(v) => setVals({ ...vals, [l.id]: v })}
                  />
                  {codes[l.id]?.length ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="mt-1 h-7 w-full px-2 text-xs"
                      onClick={() => setCodes({ ...codes, [l.id]: [] })}
                      title={codes[l.id].join(", ")}
                    >
                      {codes[l.id].length} scanned · clear
                    </Button>
                  ) : null}
                </span>
              ),
            },
            {
              label: "Left after",
              align: "right",
              render: (l) => qty(remaining(l), l.uom),
            },
          ]}
        />
      </FieldGroup>
    </FormDialog>
  );
}

export function DispatchDrawer({ id, onClose, onChanged }: { id: number | null; onClose: () => void; onChanged?: () => void }) {
  const { can } = useAuth();
  const { data: d, loading, error, reload } = useRecord<DDetail>("/dispatches", id);
  const [mode, setMode] = useState<"ship" | "deliver" | "check" | "return" | "transport" | "cancel" | "shortage" | null>(null);
  const refresh = () => {
    void reload();
    onChanged?.();
  };
  const step = d ? dispatchNextStep(d) : null;
  const replacement = d?.replacements?.find((r) => ["packed", "in_transit"].includes(r.status));
  const go = can("sales.dispatch");
  const stepButton = !d || !step ? null
    : step.action === "ship" && go ? <Button size="sm" onClick={() => setMode("ship")}><Truck className="h-4 w-4" /> Mark shipped</Button>
    : step.action === "deliver" && go ? <Button size="sm" onClick={() => setMode("deliver")}><CheckCircle2 className="h-4 w-4" /> Mark delivered</Button>
    : step.action === "check" && can(["deliveries.check", "sales.dispatch"]) ? <Button size="sm" onClick={() => setMode("check")}><ClipboardCheck className="h-4 w-4" /> Check at school</Button>
    : step.action === "shortage" && go ? <Button size="sm" onClick={() => setMode("shortage")}><PackageCheck className="h-4 w-4" /> Settle the shortage</Button>
    : step.action === "replacement" && replacement ? <Button size="sm" asChild><Link to={`/sales/dispatch/${replacement.id}`}><Truck className="h-4 w-4" /> Open {replacement.dispatch_no}</Link></Button>
    : step.done && d.status !== "cancelled" && can("sales.view") ? <Button size="sm" variant="outline" asChild><Link to={`/sales/orders/${d.so_id}`}>Open {d.so_no}</Link></Button> : null;
  return (
    <RecordDrawer
      next={step && <NextStepBanner step={step} action={stepButton} />}
      open={id !== null}
      onOpenChange={(o) => !o && onClose()}
      loading={loading}
      error={error}
      wide
      title={d?.dispatch_no ?? "Dispatch"}
      icon={Truck}
      facts={d ? [
        { label: "Order", icon: FileText, value: d.so_no, href: can("sales.view") ? `/sales/orders/${d.so_id}` : undefined },
        { label: "Location", icon: Package, value: d.location_name },
        { label: "Vehicle or courier", icon: Truck, value: d.vehicle_no ?? d.transporter_name ?? d.carrier ?? "—" },
      ] : undefined}
      figures={d ? [
        { label: "Packed", value: byUnit(d.lines, (line) => line.qty, (line) => line.uom) },
        { label: "Received", value: d.check_status === "not_checked" ? "—" : byUnit(d.lines, (line) => line.received_qty ?? 0, (line) => line.uom) },
        { label: "Short", value: byUnit(d.lines, (line) => line.short_qty, (line) => line.uom), tone: d.check_status === "short" ? "warn" : undefined },
        { label: "Invoice total", value: d.invoice_total == null ? "—" : inr(d.invoice_total), sub: d.invoice_no },
      ] : undefined}
      badge={
        d && (
          <>
            <StatusBadge value={d.status} />
            <StatusBadge value={d.barcode_status} />
            {d.check_status !== "not_checked" && <StatusBadge value={d.check_status} />}
          </>
        )
      }
      subtitle={d && [d.school_name, d.customer_name !== d.school_name && d.customer_name].filter(Boolean).join(" · ")}
      actions={
        d && (
          <>
            {step?.action !== "deliver" && ["packed", "in_transit"].includes(d.status) && can("sales.dispatch") && (
              <Button size="sm" variant="outline" onClick={() => setMode("deliver")}>
                <CheckCircle2 className="h-4 w-4" /> Mark delivered
              </Button>
            )}
            {step?.action !== "check" && d.status !== "cancelled" && d.check_status === "not_checked" && can(["deliveries.check", "sales.dispatch"]) && (
              <Button size="sm" variant="outline" onClick={() => setMode("check")}>
                <ClipboardCheck className="h-4 w-4" /> Check at school
              </Button>
            )}
            {can("sales.return") && (
              <Button size="sm" variant="outline" onClick={() => setMode("return")}>
                <Undo2 className="h-4 w-4" /> Sales return
              </Button>
            )}
            {["packed", "in_transit"].includes(d.status) && d.check_status === "not_checked" && can("sales.dispatch") && !(d.cancel_approval && d.cancel_approval.status === "pending") && (
              <Button size="sm" variant="destructiveOutline" onClick={() => setMode("cancel")}>
                <RotateCcw className="h-4 w-4" /> {d.status === "packed" ? "Cancel this dispatch" : "Reverse (on the road)"}
              </Button>
            )}
            {d.status !== "cancelled" && can("sales.dispatch") && (
              <Button size="sm" variant="outline" onClick={() => setMode("transport")}>
                <Pencil className="h-4 w-4" /> Transport
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => openPrintPreview(`/print/dispatches/${d.id}`, `Challan ${d.dispatch_no}`)}>
              <FileText className="h-4 w-4" /> Challan
            </Button>
            {(d.measured_people ?? 0) > 0 && (
              <Button size="sm" variant="outline" onClick={() => openPrintPreview(`/print/dispatches/${d.id}/packing-list`, `Packing list ${d.dispatch_no}`)}>
                <Printer className="h-4 w-4" /> Packing list
              </Button>
            )}
            {d.invoice_id && (
              <Button size="sm" variant="outline" onClick={() => openPrintPreview(`/print/invoices/${d.invoice_id}`, d.invoice_no ?? "Invoice")}>
                <Printer className="h-4 w-4" /> Invoice
              </Button>
            )}
          </>
        )
      }
    >
      {d && (
        <>
          <Facts
            cols={4}
            items={[
              ["Packed", `${formatDateTime(d.packed_at)}${d.packed_by_name ? ` · ${d.packed_by_name}` : ""}`],
              ["Shipped", formatDate(d.dispatch_date)],
              ["Transporter", d.vehicle_no ? d.transporter_name ?? d.carrier : null],
              ["LR / docket", d.lr_no ? `${d.lr_no}${d.lr_date ? ` · ${formatDate(d.lr_date)}` : ""}` : d.tracking_no],
              ["E-way bill", d.ewb_no ? `${d.ewb_no}${d.ewb_date ? ` · ${formatDate(d.ewb_date)}` : ""}` : null],
              ["Delivered", formatDateTime(d.delivered_at)],
              ["Proof", d.delivery_proof],
              ["Ship to", d.ship_to],
              ["Received at school by", d.received_by_name],
              ["Checked by", d.checked_by_name ? `${d.checked_by_name}${d.checked_at ? ` · ${formatDateTime(d.checked_at)}` : ""}` : null],
              ["Check note", d.check_note],
            ]}
          />
          {d.is_replacement && d.replacement_for_dispatch_no && (
            <p className="rounded border border-primary/35 bg-primary/10 px-3 py-2 text-sm text-primary">No-charge replacement for {d.replacement_for_dispatch_no} — it has no invoice.</p>
          )}
          {d.cancel_approval && d.status !== "cancelled" && (
            <p className="rounded border border-warning/35 bg-warning/10 px-3 py-2 text-sm text-warning">
              Reversal {d.cancel_approval.request_no} is {d.cancel_approval.status === "pending" ? "waiting for a second person to approve" : d.cancel_approval.status}
              {d.cancel_reason ? ` — “${d.cancel_reason}”` : ""}.{d.cancel_approval.decision_note ? ` ${d.cancel_approval.decision_note}` : ""}
            </p>
          )}
          {d.status === "cancelled" && d.cancel_reason && (
            <p className="rounded border border-destructive/35 bg-destructive/10 px-3 py-2 text-sm text-destructive">Cancelled — “{d.cancel_reason}”. Stock and the invoice were reversed.</p>
          )}
          {d.ewb_warning && <p className="flex items-start gap-2 rounded border border-warning/35 bg-warning/10 px-3 py-2 text-sm text-warning"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{d.ewb_warning}</p>}
          <Pipeline title="Dispatch progress" label="Dispatch progress" steps={dispatchStages(d)} />
          <DrawerSection title="Items sent and counted">
            <MiniTable
              rows={d.lines}
              columns={[
                {
                  label: "Item",
                  render: (l) => (
                    <span>
                      {l.item_name}
                      {l.size ? ` · ${l.size}` : ""}
                      {l.printed_name ? <span className="block text-xs">“{l.printed_name}”</span> : null}
                    </span>
                  ),
                },
                { label: "Dispatched", align: "right", render: (l) => qty(l.qty, l.uom) },
                {
                  label: "Received at school",
                  align: "right",
                  render: (l) => (l.received_qty !== null ? qty(l.received_qty, l.uom) : "—"),
                },
                {
                  label: "Short",
                  align: "right",
                  render: (l) => (l.short_qty > 0 ? <span className="font-semibold text-destructive">{qty(l.short_qty, l.uom)}</span> : "—"),
                },
                { label: "Returned", align: "right", render: (l) => (l.returned_qty ? qty(l.returned_qty, l.uom) : "—") },
                {
                  label: "Shortage settled",
                  render: (l) =>
                    l.short_qty <= 0 ? (
                      "—"
                    ) : l.shortage_action === "credit_note" ? (
                      <span>{qty(l.shortage_resolved_qty ?? 0, l.uom)} credited · {l.shortage_credit_note_no}</span>
                    ) : l.shortage_action === "replace" ? (
                      <span>{qty(l.shortage_resolved_qty ?? 0, l.uom)} replaced · {l.shortage_replacement_dispatch_no}</span>
                    ) : (
                      <span className="text-warning">Not settled yet</span>
                    ),
                },
              ]}
            />
          </DrawerSection>
          {d.delivery_note && (
            <DrawerSection title="Delivery note" aside>
              <p className="whitespace-pre-line text-sm">{d.delivery_note}</p>
            </DrawerSection>
          )}
        </>
      )}
      {d && mode === "ship" && <ShipDialog d={d} onClose={() => setMode(null)} onDone={refresh} />}
      {d && mode === "transport" && <TransportDialog d={d} onClose={() => setMode(null)} onDone={refresh} />}
      {d && mode === "deliver" && <DeliverDialog d={d} onClose={() => setMode(null)} onDone={refresh} />}
      {d && mode === "check" && <CheckDialog d={d} onClose={() => setMode(null)} onDone={refresh} />}
      {d && mode === "return" && <ReturnDialog d={d} onClose={() => setMode(null)} onDone={refresh} />}
      {d && mode === "cancel" && <CancelDispatchDialog d={d} onClose={() => setMode(null)} onDone={refresh} />}
      {d && mode === "shortage" && <ShortageDialog d={d} onClose={() => setMode(null)} onDone={refresh} />}
    </RecordDrawer>
  );
}

function dispatchStages(d: DDetail): Step[] {
  const checked = d.check_status !== "not_checked";
  const steps = [
    { key: "packed", title: "Packed", detail: d.packed_at ? formatDateTime(d.packed_at) : undefined, done: true },
    { key: "shipped", title: "Shipped", detail: d.dispatch_date ? formatDate(d.dispatch_date) : undefined, done: Boolean(d.dispatch_date) || d.status === "in_transit" || d.status === "delivered" },
    { key: "delivered", title: "Delivered", detail: d.delivered_at ? formatDateTime(d.delivered_at) : undefined, done: d.status === "delivered" },
    { key: "counted", title: "Counted", detail: d.checked_at ? formatDateTime(d.checked_at) : undefined, done: checked },
    ...(d.check_status === "short" || d.check_status === "resolved"
      ? [{ key: "shortage", title: "Settle shortage", detail: undefined, done: d.check_status === "resolved" }]
      : []),
  ];
  const current = steps.findIndex((stage) => !stage.done);
  return steps.map(({ key, title, detail, done }, index) => ({
    key, title, detail,
    state: d.status === "cancelled" && index === Math.max(0, current) ? "stopped" : done ? "done" : index === current && d.status !== "cancelled" ? "current" : "todo",
  }));
}

/** GA3-23 — undo a dispatch. Packed: at once. On the road: custody proof, then a second person approves. */
function CancelDispatchDialog({ d, onClose, onDone }: { d: DDetail; onClose: () => void; onDone: () => void }) {
  const onRoad = d.status !== "packed";
  const [reason, setReason] = useState("");
  const [proof, setProof] = useState("");
  const title = onRoad ? `Reverse ${d.dispatch_no} (on the road)` : `Cancel ${d.dispatch_no}`;
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={title}
      submitLabel={onRoad ? "Send for approval" : "Cancel the dispatch"}
      description={
        onRoad
          ? "The goods have left. Say who confirmed they are coming back; a second person must approve before stock and the invoice are reversed."
          : "Stock goes back to the shelf, the pieces return to stock, and the invoice is reversed. Nothing has left the place yet."
      }
      confirmSubmit={{ title: `${title}?`, body: onRoad ? "A second person will be asked to approve." : "Stock and the invoice are reversed now. This cannot be undone." }}
      onSubmit={async ({ idempotencyKey }) => {
        if (!reason.trim()) throw new Error("Say why this dispatch is being undone.");
        if (onRoad && !proof.trim()) throw new Error("Say who confirmed the goods are back, or attach the proof.");
        const r = await api.post(`/dispatches/${d.id}/cancel`, { reason, ...(onRoad ? { custody_proof: proof } : {}) }, { idempotencyKey });
        onDone();
        return r;
      }}
    >
      <Field label="Why" required>
        <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} placeholder="Packed against the wrong order" />
      </Field>
      {onRoad && (
        <Field label="Custody proof" required hint="Who confirmed the goods are back — driver, gate pass or call note">
          <Input value={proof} onChange={(e) => setProof(e.target.value)} placeholder="Driver Murugan called at 4 pm, goods back at the gate" />
        </Field>
      )}
    </FormDialog>
  );
}

/** GA3-24 — settle a counted-short delivery per line: a credit note, or a no-charge replacement dispatch. Once only. */
function ShortageDialog({ d, onClose, onDone }: { d: DDetail; onClose: () => void; onDone: () => void }) {
  const open = d.lines.filter((l) => l.short_qty - (l.shortage_resolved_qty ?? 0) > 0.0005);
  const [act, setAct] = useState<Record<number, "credit_note" | "replace" | "">>({});
  const [take, setTake] = useState<Record<number, string>>(Object.fromEntries(open.map((l) => [l.id, String(l.short_qty - (l.shortage_resolved_qty ?? 0))])));
  const [note, setNote] = useState("");
  const [oldest, setOldest] = useState(true);
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Settle the shortage — ${d.dispatch_no}`}
      size="lg"
      submitLabel="Settle"
      description="For each short line, either credit the school for it or send the missing pieces again at no charge. A line can be settled only once."
      confirmSubmit={{ title: "Settle this shortage?", body: "A credit note is raised, or a no-charge replacement dispatch is packed and its stock taken now. This cannot be repeated." }}
      onSubmit={async ({ idempotencyKey }) => {
        const lines = open
          .filter((l) => act[l.id])
          .map((l) => ({ dispatch_line_id: l.id, action: act[l.id], qty: Number(take[l.id]) || undefined }));
        if (!lines.length) throw new Error("Choose what to do for at least one line.");
        const r = await api.post(`/dispatches/${d.id}/resolve-shortage`, { note: note || undefined, assign_oldest_pieces: oldest, lines }, { idempotencyKey });
        onDone();
        return r;
      }}
    >
      <MiniTable
        rows={open}
        columns={[
          { label: "Item", render: (l) => <span>{l.item_name}{l.size ? ` · ${l.size}` : ""}</span> },
          { label: "Short", align: "right", render: (l) => qty(l.short_qty - (l.shortage_resolved_qty ?? 0), l.uom) },
          {
            label: "Settle by",
            render: (l) => (
              <NativeSelect
                value={act[l.id] ?? ""}
                onChange={(v) => setAct({ ...act, [l.id]: v as "credit_note" | "replace" | "" })}
                aria-label={`Settle ${l.item_name} by`}
                options={[
                  { value: "", label: "Leave for now" },
                  { value: "credit_note", label: "Credit note" },
                  { value: "replace", label: "Send again, no charge" },
                ]}
              />
            ),
          },
          {
            label: "How many",
            width: "w-32",
            align: "right",
            render: (l) => <NumberStepper uom={l.uom} min={0} value={take[l.id] ?? ""} onChange={(v) => setTake({ ...take, [l.id]: v })} />,
          },
        ]}
      />
      <label className="flex items-center gap-2 text-sm">
        <Switch checked={oldest} onCheckedChange={setOldest} /> Pick the oldest pieces for coded replacements
      </label>
      <Field label="Note">
        <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Three missing in the bundle — confirmed by phone" />
      </Field>
    </FormDialog>
  );
}

function CheckDialog({ d, onClose, onDone }: { d: DDetail; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({
    received_by_name: "",
    checked_by_name: "",
    barcode_status: d.barcode_status as BarcodeStatus,
    note: "",
  });
  const [vals, setVals] = useState<Record<number, string>>(
    Object.fromEntries(d.lines.map((l) => [l.id, String(l.qty)])),
  );
  const totalDispatched = d.lines.reduce((s, l) => s + l.qty, 0);
  const totalReceived = d.lines.reduce((s, l) => s + (Number(vals[l.id]) || 0), 0);
  const totalShort = d.lines.reduce((s, l) => s + Math.max(0, l.qty - (Number(vals[l.id]) || 0)), 0);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`School receipt check — ${d.dispatch_no}`} confirmSubmit={{ title: (`School receipt check — ${d.dispatch_no}`) + "?", body: "This records the school's received quantities and any shortages for this dispatch.", confirmLabel: totalShort > 0 ? `Record count (${totalShort} short)` : "Record count — all received" }}
      size="lg"
      submitLabel={totalShort > 0 ? `Record count (${totalShort} short)` : "Record count — all received"}
      description="Count every line once at the school. If any line is short, the delivery is marked Short and the missing quantity is kept per line."
      footerNote={`${totalReceived} of ${totalDispatched} received${totalShort > 0 ? ` · ${totalShort} short` : " · nothing short"}`}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(
          `/dispatches/${d.id}/check`,
          {
            received_by_name: f.received_by_name,
            checked_by_name: f.checked_by_name,
            barcode_status: f.barcode_status,
            note: f.note || null,
            lines: d.lines.map((l) => ({
              dispatch_line_id: l.id,
              received_qty: Number(vals[l.id] ?? 0),
            })),
          },
          { idempotencyKey },
        );
        onDone();
        return r;
      }}
    >
      <FieldGroup cols={2}>
        <Field label="Received at school by" required hint="School coordinator, storekeeper or principal">
          <Input value={f.received_by_name} onChange={(e) => setF({ ...f, received_by_name: e.target.value })} placeholder="Mr. Prakash (Storekeeper)" />
        </Field>
        <Field label="Checked / counted by" required hint="Who counted the bundles">
          <Input value={f.checked_by_name} onChange={(e) => setF({ ...f, checked_by_name: e.target.value })} placeholder="Senthil + Mr. Prakash" />
        </Field>
        <Field label="Barcode status" className="sm:col-span-2">
          <SegmentedControl value={f.barcode_status} onChange={(barcode_status) => setF({ ...f, barcode_status })} options={BARCODE_OPTIONS} />
        </Field>
      </FieldGroup>

      <MiniTable
        rows={d.lines}
        columns={[
          { label: "Item / size", render: (l) => `${l.item_name}${l.size ? ` · ${l.size}` : ""}` },
          { label: "Dispatched", align: "right", render: (l) => qty(l.qty, l.uom) },
          {
            label: "Received qty",
            width: "w-36",
            align: "right",
            render: (l) => (
              <NumberStepper
                value={vals[l.id] ?? ""}
                onChange={(v) => setVals({ ...vals, [l.id]: v })}
                uom={l.uom}
                min={0}
                max={l.qty}
              />
            ),
          },
          {
            label: "Short",
            align: "right",
            render: (l) => {
              const sh = Math.max(0, l.qty - (Number(vals[l.id]) || 0));
              return sh > 0 ? <span className="font-semibold text-destructive">{qty(sh, l.uom)}</span> : <span className="text-success">0</span>;
            },
          },
        ]}
      />

      <Field label="Note" hint="Optional — bundle number, shortage reason or barcode note">
        <Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="1 bundle of size 32 short — to send tomorrow" />
      </Field>
    </FormDialog>
  );
}

interface TransportForm { transporter_id: number | null; vehicle_no: string; lr_no: string; lr_date: string; distance_km: string; ewb_no: string; ewb_date: string }
const transportOf = (d: DDetail): TransportForm => ({ transporter_id: d.transporter_id, vehicle_no: d.vehicle_no ?? "", lr_no: d.lr_no ?? "", lr_date: d.lr_date ?? "", distance_km: d.distance_km ? String(d.distance_km) : "", ewb_no: d.ewb_no ?? "", ewb_date: d.ewb_date ?? "" });
const transportBody = (t: TransportForm) => ({ transporter_id: t.transporter_id, vehicle_no: t.vehicle_no || null, lr_no: t.lr_no || null, lr_date: t.lr_date || null, distance_km: t.distance_km ? Number(t.distance_km) : null, ewb_no: t.ewb_no || null, ewb_date: t.ewb_date || null });

/** Transporter, vehicle, LR and e-way bill — at ship time and editable later. Over the e-way bill limit an EWB number is needed before the goods move. */
function TransportFields({ t, set, value, errors }: { t: TransportForm; set: (p: Partial<TransportForm>) => void; value: number | null; errors: Record<string, string> }) {
  const [options, setOptions] = useState<{ id: number; name: string; default_vehicle: string | null }[]>([]);
  useEffect(() => {
    api.get<{ id: number; name: string; default_vehicle: string | null }[]>("/transporters", { active: 1, per_page: 200 }).then((r) => setOptions(r.data ?? [])).catch(() => setOptions([]));
  }, []);
  const needEwb = value !== null && value > 50000 && !t.ewb_no;
  return (
    <FieldGroup title="Transport and e-way bill" cols={3}>
      <Field label="Transporter" error={errors.transporter_id}>
        <NativeSelect value={t.transporter_id ?? ""} placeholder="Own vehicle / none" options={[{ value: "", label: "Own vehicle / none" }, ...options.map((o) => ({ value: o.id, label: o.name }))]}
          onChange={(v) => { const o = options.find((x) => x.id === Number(v)); set({ transporter_id: v ? Number(v) : null, vehicle_no: t.vehicle_no || o?.default_vehicle || "" }); }} />
      </Field>
      <Field label="Vehicle no." error={errors.vehicle_no}><CodeInput length={15} extra="-" value={t.vehicle_no} placeholder="TN47AB1234" onChange={(v) => set({ vehicle_no: v })} /></Field>
      <Field label="Distance (km)" error={errors.distance_km}><NumberStepper uom="km" min={0} value={t.distance_km} onChange={(v) => set({ distance_km: v })} /></Field>
      <Field label="LR / docket no." error={errors.lr_no}><Input className="max-w-xs" value={t.lr_no} onChange={(e) => set({ lr_no: e.target.value })} /></Field>
      <Field label="LR date" error={errors.lr_date}><DateInput value={t.lr_date} onChange={(v) => set({ lr_date: v })} presets={["today", "yesterday"]} /></Field>
      <div />
      <Field label="E-way bill no." error={errors.ewb_no} hint="12 digits, from ewaybillgst.gov.in"><CodeInput digitsOnly length={12} value={t.ewb_no} onChange={(v) => set({ ewb_no: v })} placeholder="331009876543" /></Field>
      <Field label="E-way bill date" error={errors.ewb_date}><DateInput value={t.ewb_date} onChange={(v) => set({ ewb_date: v })} presets={["today", "yesterday"]} /></Field>
      {needEwb && <p className="col-span-full flex items-start gap-2 rounded border border-warning/35 bg-warning/10 px-3 py-2 text-xs text-warning"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />The consignment is worth {inr(value)} — over ₹50,000 an e-way bill is needed before the goods move.</p>}
    </FieldGroup>
  );
}

function ShipDialog({ d, onClose, onDone }: { d: DDetail; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ dispatch_date: todayIso(), tracking_no: "", delivery_note: "" });
  const [t, setT] = useState<TransportForm>(transportOf(d));
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Ship ${d.dispatch_no}`} confirmSubmit={{ title: (`Ship ${d.dispatch_no}`) + "?", body: "This dispatch will be marked shipped and the goods will be on their way.", confirmLabel: "Mark shipped" }} submitLabel="Mark shipped" size="sm" onFieldErrors={setErrors}
      onSubmit={async () => { const r = await api.post(`/dispatches/${d.id}/ship`, { ...f, tracking_no: f.tracking_no || null, delivery_note: f.delivery_note || null, ...transportBody(t) }); onDone(); return r; }}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Dispatch date" required error={errors.dispatch_date}><DateInput value={f.dispatch_date} onChange={(v) => setF({ ...f, dispatch_date: v })} presets={["today", "yesterday"]} /></Field>
        <Field label="Courier tracking no." hint="For a courier parcel"><Input className="max-w-xs" value={f.tracking_no} onChange={(e) => setF({ ...f, tracking_no: e.target.value })} /></Field>
        <Field label="Delivery note" className="sm:col-span-2"><Textarea rows={2} value={f.delivery_note} onChange={(e) => setF({ ...f, delivery_note: e.target.value })} /></Field>
      </div>
      <TransportFields t={t} set={(p) => setT({ ...t, ...p })} value={d.invoice_total} errors={errors} />
    </FormDialog>
  );
}

function TransportDialog({ d, onClose, onDone }: { d: DDetail; onClose: () => void; onDone: () => void }) {
  const [t, setT] = useState<TransportForm>(transportOf(d));
  const [errors, setErrors] = useState<Record<string, string>>({});
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Transport · ${d.dispatch_no}`} description="The e-way bill number is also printed on this dispatch's invoice." size="lg" onFieldErrors={setErrors}
      onSubmit={async () => { const r = await api.put(`/dispatches/${d.id}/transport`, { ...transportBody(t), version: versionOf(d) }); onDone(); return r; }}>
      <TransportFields t={t} set={(p) => setT({ ...t, ...p })} value={d.invoice_total} errors={errors} />
    </FormDialog>
  );
}

function DeliverDialog({ d, onClose, onDone }: { d: DDetail; onClose: () => void; onDone: () => void }) {
  const [proof, setProof] = useState("");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Delivered — ${d.dispatch_no}`} confirmSubmit={{ title: (`Delivered — ${d.dispatch_no}`) + "?", body: "This dispatch will be marked delivered to the customer.", confirmLabel: "Mark delivered" }} size="sm" submitLabel="Mark delivered" onSubmit={async () => { const r = await api.post(`/dispatches/${d.id}/deliver`, { delivery_proof: proof || null }); onDone(); return r; }}>
      <Field label="Delivery proof" hint="Who received it, signed challan no…"><Input value={proof} onChange={(e) => setProof(e.target.value)} /></Field>
    </FormDialog>
  );
}

function ReturnDialog({ d, onClose, onDone }: { d: DDetail; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ location_id: d.location_id as number | null, reason: "size", condition: "to_check", refund_type: "credit_note", notes: "", return_date: todayIso(), allowed_by: "", barcode_present: null as boolean | null, refund_method: "cash", refund_reference: "" });
  const [vals, setVals] = useState<Record<number, string>>({});
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`Sales return — ${d.dispatch_no}`} confirmSubmit={{ title: (`Sales return — ${d.dispatch_no}`) + "?", body: "The returned quantities will enter quarantine and a credit note will be raised.", confirmLabel: "Record return" }} size="lg" submitLabel="Record return"
      description="Returned goods are held in quarantine at the return location until checked; a credit note is raised once."
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post("/sales-returns", { ...f, source_type: "dispatch", source_id: d.id, lines: Object.entries(vals).filter(([, q]) => Number(q) > 0).map(([id, q]) => ({ source_line_id: Number(id), qty: q })) }, { idempotencyKey });
        onDone();
        return r;
      }}>
      <MiniTable rows={d.lines} columns={[{ label: "Item", render: (l) => `${l.item_name}${l.size ? ` · ${l.size}` : ""}` }, { label: "Shipped", align: "right", render: (l) => qty(l.qty, l.uom) }, { label: "Returned", align: "right", render: (l) => qty(l.returned_qty, l.uom) },
        { label: "Return qty", width: "w-36", align: "right", render: (l) => <NumberStepper uom={l.uom} min={0} value={vals[l.id] ?? ""} onChange={(v) => setVals({ ...vals, [l.id]: v })} /> }]} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Return location" required><LocationSelect value={f.location_id} onChange={(v) => setF({ ...f, location_id: v })} types={["warehouse", "shop"]} mine /></Field>
        <Field label="Reason" required><ChoiceChips value={f.reason} onChange={(v) => setF({ ...f, reason: String(v) })} options={[{ value: "size", label: "Wrong size" }, { value: "defect", label: "Defect" }, { value: "wrong_item", label: "Wrong item" }, { value: "excess", label: "Excess supplied" }, { value: "other", label: "Other" }]} /></Field>
        <Field label="Condition" required><ChoiceChips value={f.condition} onChange={(v) => setF({ ...f, condition: String(v) })} options={[{ value: "to_check", label: "To check" }, { value: "resellable", label: "Looks resellable" }, { value: "damaged", label: "Damaged" }]} /></Field>
        <Field label="Give back" hint={f.refund_type === "voucher" ? "The customer takes the other size at the counter with this voucher" : f.refund_type === "refund" ? "What is still unpaid on the order comes off first" : undefined}><SegmentedControl value={f.refund_type} onChange={(v) => setF({ ...f, refund_type: v })} options={[{ value: "credit_note", label: "Credit note" }, { value: "voucher", label: "Voucher" }, { value: "refund", label: "Money" }, { value: "none", label: "Nothing" }]} /></Field>
        {f.refund_type === "refund" && <Field label="Mode"><SegmentedControl value={f.refund_method} onChange={(v) => setF({ ...f, refund_method: v })} options={[{ value: "cash", label: "Cash" }, { value: "upi", label: "UPI" }]} /></Field>}
        {f.refund_type === "refund" && f.refund_method === "upi" && <Field label="UPI reference" required><Input value={f.refund_reference} onChange={(e) => setF({ ...f, refund_reference: e.target.value })} /></Field>}
        <Field label="Barcode still on it?"><ChoiceChips value={f.barcode_present === null ? "" : f.barcode_present ? "yes" : "no"} onChange={(v) => setF({ ...f, barcode_present: v === "yes" })} options={[{ value: "yes", label: "Yes" }, { value: "no", label: "No, label it again" }]} /></Field>
        <Field label="Allowed by" hint="Who agreed to this return; empty = you"><Input value={f.allowed_by} maxLength={120} onChange={(e) => setF({ ...f, allowed_by: e.target.value })} /></Field>
        <Field label="Notes" className="sm:col-span-2"><Textarea rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>
      <p className="flex items-center gap-1 text-xs text-muted-foreground"><PackageCheck className="h-3.5 w-3.5" /> Restock or write off from the Returns tab after checking.</p>
    </FormDialog>
  );
}
