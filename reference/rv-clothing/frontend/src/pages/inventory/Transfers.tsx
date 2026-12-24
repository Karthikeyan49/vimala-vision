import { FormSummary } from "@/components/erp/FormSections";
import { Pipeline, type Step } from "@/components/erp/Pipeline";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { transferNextStep } from "@/lib/nextSteps";
import { RowActionsMenu } from "@/components/RowActionsMenu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useEffect, useRef, useState } from "react";
import { generatePath, Link, useLocation, useNavigate } from "react-router-dom";
import {
  AlertTriangle, ArrowRight, Ban, CalendarDays, Camera, ClipboardList, Eye, FileEdit, Flag, IndianRupee, MapPin, PackageCheck, Pencil, Plus, Printer, ShieldAlert, Split, Trash2, Truck, UserRound,
} from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { Checks, DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { LineEditor } from "@/components/erp/LineEditor";
import { Panel } from "@/components/erp/Panel";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { LocationSelect, VariantPicker } from "@/components/erp/Pickers";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { ListExport } from "@/components/raymond/ListExport";
import { ChoiceChips, CodeInput, DateInput, FieldGroup, NumberStepper, SegmentedControl } from "@/components/forms";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { FilterSelect } from "@/components/FilterSelect";
import { StatusBadge } from "@/components/StatusBadge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { CameraScanButton } from "@/components/scan/CameraScanner";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useRecord } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { apiUpload } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { toast } from "sonner";
import { EXPORTS } from "@/lib/exportColumns";
import { formatDate, formatDateTime, inr } from "@/lib/format";
import { openPrintPreview } from "@/lib/printPreview";
import { statusLabel } from "@/lib/status";
import { qty } from "@/lib/units";
import type { CountsSummary } from "@/types/common";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { versionOf } from "@/lib/editVersion";

interface UomTotals {
  uom: string;
  requested: number;
  dispatched: number;
  received: number;
  damaged: number;
  lost: number;
  returned: number;
}

interface TransferRow {
  id: number;
  transfer_no: string;
  status: string;
  priority: string;
  required_date: string | null;
  created_at: string;
  from_name: string;
  to_name: string;
  transporter: string | null;
  vehicle_no: string | null;
  ewb_no: string | null;
  ewb_date: string | null;
  items: string | null;
  line_count: number;
  requested: number;
  dispatched: number;
  received: number;
  damaged: number;
  lost?: number;
  returned?: number;
  open_damaged?: number;
  qty_by_uom?: UomTotals[];
  mixed_uom?: boolean;
}

interface TLine {
  id: number;
  variant_id: number;
  variant_sku: string;
  size: string | null;
  item_name: string;
  uom: string;
  hsn_code?: string | null;
  barcode_per_piece?: boolean;
  lot_no: string;
  requested_qty: number;
  dispatched_qty: number;
  received_qty: number;
  damaged_qty: number;
  lost_qty?: number;
  damaged_cleared_qty?: number;
  returned_qty?: number;
  in_transit_qty: number;
  open_damaged_qty?: number;
  source_available: number;
  unit_cost?: number | null;
  line_value?: number;
  pieces?: { id: number; code: string; status: string; location_id: number }[];
}

interface DamageDispRow {
  id: number;
  transfer_line_id: number;
  variant_id: number;
  variant_sku: string;
  item_name: string;
  lot_no: string;
  action: "restock" | "write_off" | "return_to_source";
  qty: number;
  uom: string;
  reason: string | null;
  status: "posted" | "pending_approval" | "rejected";
  approval_id: number | null;
  return_transfer_id: number | null;
  return_transfer_no: string | null;
  created_at: string;
  created_by_name: string | null;
  resolved_by_name: string | null;
}

interface PhotoRow {
  id: number;
  original_name: string;
  caption: string | null;
  created_at: string;
  url: string;
  thumb_url: string;
}

interface TDetail {
  id: number;
  transfer_no: string;
  status: string;
  priority: string;
  required_date: string | null;
  remarks: string | null;
  proof_note: string | null;
  transporter: string | null;
  vehicle_no: string | null;
  ewb_no: string | null;
  ewb_date: string | null;
  from_location_id: number;
  to_location_id: number;
  from_name: string;
  from_type?: string;
  to_name: string;
  requested_by_name: string | null;
  dispatched_by_name: string | null;
  dispatched_at: string | null;
  received_by_name: string | null;
  received_at: string | null;
  created_at: string;
  total_value?: number;
  eway_threshold?: number;
  eway_missing?: boolean;
  qty_by_uom?: UomTotals[];
  mixed_uom?: boolean;
  approval?: { id: number; request_no: string; status: string; decision_note: string | null; decided_by_name: string | null; decided_at: string | null } | null;
  loss_approval?: { id: number; request_no: string; status: string; amount: number | null; reason: string | null; decision_note: string | null; decided_by_name: string | null; decided_at: string | null } | null;
  damage_dispositions?: DamageDispRow[];
  photos?: PhotoRow[];
  lines: TLine[];
}

function formatTransferUom(uoms: UomTotals[] | undefined, field: keyof Omit<UomTotals, "uom">, fallback: number): string {
  if (uoms && uoms.length > 0) {
    const parts = uoms.filter((u) => Number(u[field]) > 0).map((u) => qty(Number(u[field]), u.uom));
    if (parts.length > 0) return parts.join(" + ");
    return fallback > 0 ? String(fallback) : "—";
  }
  return fallback > 0 ? String(fallback) : "—";
}

interface NewLine {
  variant_id: number | null;
  label?: string;
  uom?: string;
  available?: number;
  lot_no: string;
  requested_qty: string;
  /** Pieces still waiting for labels: they are labelled where they arrive. */
  unlabelled?: boolean;
}

export interface TransferPrefill {
  newTransfer?: boolean;
  from?: number | null;
  to?: number | null;
  variant?: { id: number; label: string; uom: string };
  qty?: number;
}

// eslint-disable-next-line react-refresh/only-export-components
export const newTransferForm = (warehouse: number | null, pre?: TransferPrefill | null): Record<string, any> => ({
  from_location_id: pre?.from ?? warehouse,
  to_location_id: pre?.to ?? null,
  required_date: "",
  priority: "normal",
  remarks: "",
  lines: [
    {
      variant_id: pre?.variant?.id ?? null,
      label: pre?.variant?.label,
      uom: pre?.variant?.uom,
      lot_no: "",
      requested_qty: pre?.qty ? String(pre.qty) : "",
    },
  ],
});

/** IN-02 Stock Transfers — a single movement workflow from Karur warehouse to shop, stall or production unit. */
export default function Transfers() {
  const { can } = useAuth();
  const { stockLocations } = useReference();
  const location = useLocation();
  const navigate = useNavigate();
  const list = useServerList<TransferRow, CountsSummary>(listFetcher("/transfers"), {
    defaultSort: "date",
    defaultDir: "desc",
    filterKeys: ["status", "location_id"],
    tabKeys: ["status"],
  });
  useOpenRedirect((id) => `/inventory/transfers/${id}`);

  const counts = list.summary?.counts ?? {};

  // Opened from Stock Overview, Stalls or the Replenishment Planner with a prefilled line.
  useEffect(() => {
    const st = location.state as TransferPrefill | null;
    if (st?.newTransfer && can("stock.transfer")) {
      navigate("/inventory/transfers/new", { replace: true, state: st });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state]);

  const columns: Column<TransferRow>[] = [
    {
      key: "no",
      label: "Transfer no",
      sortKey: "date",
      render: (r) => (
        <div data-list-cell="">
          <p>
            <strong>{r.transfer_no}</strong>
            <small>
              {formatDate(r.created_at)}
              {r.priority !== "normal" ? ` · ${r.priority}` : ""}
            </small>
          </p>
        </div>
      ),
    },
    {
      key: "route",
      label: "From → to",
      render: (r) => (
        <span className="flex items-center gap-1 text-sm">
          {r.from_name} <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" /> {r.to_name}
        </span>
      ),
    },
    { key: "items", label: "Item", render: (r) => <span className="line-clamp-2 text-xs" title={r.items || undefined}>{r.items}</span> },
    {
      key: "transport", minor: true,
      label: "Transport / e-way bill",
      render: (r) =>
        r.ewb_no || r.vehicle_no || r.transporter ? (
          <span className="text-xs">
            {r.vehicle_no ?? r.transporter ?? ""}
            {r.ewb_no ? (
              <span className="block font-mono text-xs text-muted-foreground">E-way bill {r.ewb_no}</span>
            ) : null}
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        ),
    },
    { key: "dispatched", label: "Dispatched", align: "right", render: (r) => <>{formatTransferUom(r.qty_by_uom, "dispatched", r.dispatched)}<small className="block text-muted-foreground">{formatTransferUom(r.qty_by_uom, "requested", r.requested)} requested</small></> },
    {
      key: "received",
      label: "Received",
      align: "right",
      render: (r) =>
        r.received || r.damaged || r.lost ? (
          <span>
            {formatTransferUom(r.qty_by_uom, "received", r.received)}
            {r.damaged ? <span className="block text-xs text-warning">{formatTransferUom(r.qty_by_uom, "damaged", r.damaged)} damaged</span> : null}
            {r.lost ? <span className="block text-xs text-destructive">{formatTransferUom(r.qty_by_uom, "lost", r.lost)} lost</span> : null}
          </span>
        ) : (
                  "—"
        ),
    },
    { key: "required", minor: true, label: "Required", sortKey: "required", render: (r) => formatDate(r.required_date) },
    { key: "status", label: "Status", sortKey: "status", render: (r) => <StatusBadge value={r.status} /> },
  ];

  return (
    <Screen
      code="IN-02"
      title="Stock Transfers"
      description="Send stock from one location to another and receive it there."
      actions={
        <>
          <ListExport spec={EXPORTS.transfers} list={list} />
          {can("stock.transfer") && (
            <Button onClick={() => navigate("/inventory/transfers/new")}>
              <Plus className="h-4 w-4" /> New transfer
            </Button>
          )}
        </>
      }
    >
      <div>
        <ListTabs
          ariaLabel="Transfer status"
          value={list.filters.status ?? ""}
          onValueChange={(v) => list.setFilter("status", v)}
          tabs={[
            { value: "", label: "All", count: counts.all },
            { value: "requested", label: "Requested", count: counts.requested },
            { value: "in_transit", label: "In transit", count: counts.in_transit },
            { value: "received", label: "Received", count: counts.received },
            { value: "cancelled", label: "Cancelled", count: counts.cancelled },
          ]}
        />
        <ListShell
          list={list}
          columns={columns}
          searchPlaceholder="Search transfer no, location or item…"
          rowHref={(r) => `/inventory/transfers/${r.id}`}
          rowLabel={(r) => r.transfer_no}
          rowActions={(r) => <>
            <DropdownMenuItem onSelect={() => navigate(`/inventory/transfers/${r.id}`)}><Eye className="h-4 w-4" /> Open</DropdownMenuItem>
            {can("stock.transfer") && ["requested", "approved"].includes(r.status) && <DropdownMenuItem onSelect={() => navigate(`/inventory/transfers/${r.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>}
            <DropdownMenuItem onSelect={() => openPrintPreview(`/print/transfers/${r.id}`, r.transfer_no)}><Printer className="h-4 w-4" /> Print transfer note</DropdownMenuItem>
          </>}
          itemLabel="transfers"
          mainFilter={
            <FilterSelect
              icon={MapPin}
              value={list.filters.location_id}
              onChange={(v) => list.setFilter("location_id", v)}
              allLabel="All locations"
              options={stockLocations.map((l) => ({ value: String(l.id), label: l.name }))}
            />
          }
        />
      </div>
      
    </Screen>
  );
}

export function TransferForm({
  form,
  setForm,
  onDone,
}: {
  form: Record<string, any>;
  setForm: (f: Record<string, any> | null) => void;
  onDone: (id: number) => void;
}) {
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  const [scanCode, setScanCode] = useState("");
  const [scanning, setScanning] = useState(false);

  const appendLines = (itemsToAdd: { variant_id: number; label: string; uom?: string; lot_no?: string; qty: number }[]) => {
    const next: NewLine[] = (form.lines as NewLine[]).filter((l) => l.variant_id !== null);
    for (const add of itemsToAdd) {
      const lot = add.lot_no ?? "";
      const idx = next.findIndex((l) => l.variant_id === add.variant_id && (l.lot_no || "") === lot);
      if (idx >= 0) {
        const cur = Number(next[idx].requested_qty) || 0;
        next[idx] = { ...next[idx], requested_qty: String(Math.round((cur + add.qty) * 1000) / 1000) };
      } else {
        next.push({
          variant_id: add.variant_id,
          label: add.label,
          uom: add.uom,
          lot_no: lot,
          requested_qty: String(add.qty),
        });
      }
    }
    set("lines", next.length ? next : [{ variant_id: null, lot_no: "", requested_qty: "" }]);
  };

  const handleScan = async (raw = scanCode) => {
    const code = raw.trim();
    if (!code || scanning) return;
    setScanning(true);
    try {
      const params: Record<string, string | number> = { code };
      if (form.from_location_id) params.location_id = form.from_location_id;
      const r = await api.get<{
        type: string; code: string; variant_id?: number | null; label?: string; uom?: string;
        qty?: number; lot_no?: string; available_metres?: number; fabric_label?: string;
        bundle_id?: number | null; stocked?: boolean; note?: string; status?: string;
      }>("/barcodes/lookup", params);
      const res = r.data;
      if (res.type === "package" && res.bundle_id) {
        if (res.stocked && res.variant_id) {
          appendLines([{ variant_id: res.variant_id, label: res.label ?? code, uom: "set", qty: 1 }]);
          toast.success(`Added package ${res.label ?? code}`);
        } else {
          const bRes = await api.get<{ name: string; parts: { variant_id: number; label: string; uom: string; qty: number }[] }>(`/bundles/${res.bundle_id}`);
          const parts = bRes.data.parts ?? [];
          if (!parts.length) {
            toast.error(`Set ${res.label ?? code} has no items.`);
          } else {
            appendLines(parts.map((p) => ({ variant_id: p.variant_id, label: p.label, uom: p.uom, qty: p.qty })));
            toast.success(`Added ${parts.length} item${parts.length === 1 ? "" : "s"} from ${bRes.data.name}`);
          }
        }
      } else if (res.type === "roll" && res.variant_id) {
        const m = res.available_metres && res.available_metres > 0 ? res.available_metres : 1;
        appendLines([{ variant_id: res.variant_id, label: `${res.fabric_label ?? res.label ?? code}`, uom: res.uom ?? "m", lot_no: res.lot_no ?? "", qty: m }]);
        toast.success(`Added roll ${res.label} (${qty(m, "m")})`);
      } else if (res.variant_id) {
        if (res.type === "piece" && res.status && res.status !== "in_stock") {
          toast.error(`Piece ${res.code} is ${res.status.replace("_", " ")} and cannot be transferred.`);
          return;
        }
        const addQty = res.qty && res.qty > 0 ? res.qty : 1;
        appendLines([{ variant_id: res.variant_id, label: res.label ?? code, uom: res.uom, qty: addQty }]);
        toast.success(
          res.type === "bundle_tag"
            ? `Bundle tag ${res.code}: +${addQty} of ${res.label} — confirm the count`
            : `Added ${addQty} × ${res.label}`,
        );
      } else {
        toast.error(`Cannot add ${code} to a transfer.`);
      }
      setScanCode("");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setScanning(false);
    }
  };

  const selectedLines = form.lines.filter((line: NewLine) => line.variant_id);
  const amountByUnit = new Map<string, number>();
  for (const line of selectedLines) {
    const unit = line.uom ?? "";
    amountByUnit.set(unit, (amountByUnit.get(unit) ?? 0) + (Number(line.requested_qty) || 0));
  }
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && setForm(null)}
      title={form.id ? `Edit ${form.transfer_no}` : "New transfer"} confirmSubmit={{ title: form.id ? "Save changes?" : "Request transfer?", body: "This requests the entered quantities from the source location for the destination. Changes renew any required approval.", confirmLabel: form.id ? "Save changes" : "Request transfer" }}
      size="xl"
      summary={<FormSummary rows={[
        { label: "Items", value: selectedLines.length },
        { label: "Required by", value: formatDate(form.required_date) },
        { label: "Requested", value: [...amountByUnit].map(([unit, amount]) => qty(amount, unit)).join(" · ") || "—" },
      ]} />}
      submitLabel={form.id ? "Save changes" : "Request transfer"}
      onSubmit={async ({ idempotencyKey }) => {
        const body = {
            ...form,
            required_date: form.required_date || null,
            lines: form.lines
              .filter((l: NewLine) => l.variant_id)
              .map((l: NewLine) => ({
                variant_id: l.variant_id,
                lot_no: l.lot_no,
                requested_qty: l.requested_qty,
                ...(l.unlabelled ? { unlabelled: true } : {}),
              })),
          };
        const r = form.id ? await api.put<{ id: number }>(`/transfers/${form.id}`, body, { idempotencyKey }) : await api.post<{ id: number }>("/transfers", body, { idempotencyKey });
        onDone(r.data.id);
        return r;
      }}
    >
      <FieldGroup title="Locations" cols={2}>
        <Field label="From location" required>
          <LocationSelect
            value={form.from_location_id}
            onChange={(v) => setForm({ ...form, from_location_id: v, to_location_id: form.to_location_id === v ? null : form.to_location_id })}
            types={["warehouse", "shop", "stall", "unit", "school", "samples"]}
          />
        </Field>
        <Field label="To location" required>
          <LocationSelect
            value={form.to_location_id}
            onChange={(v) => set("to_location_id", v)}
            excludeIds={form.from_location_id ? [form.from_location_id] : undefined}
            disabled={!form.from_location_id}
            placeholder={form.from_location_id ? "Choose destination…" : "Choose From location first"}
            types={["warehouse", "shop", "stall", "unit", "school", "samples"]}
          />
        </Field>
      </FieldGroup>
      <FieldGroup title="Scan items" cols={1}>
      <Field label="Scan barcode" hint="Scan a garment, piece code, bundle tag, fabric roll, or set barcode and press Enter">
        <div className="flex min-w-0 items-center gap-2">
          <Input data-own-enter=""
            aria-label="Scan barcode"
            value={scanCode}
            onChange={(e) => setScanCode(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void handleScan(); } }}
            placeholder="Scan piece code, bundle tag, roll or set…"
            className="min-w-0 max-w-md flex-1 font-mono"
          />
          <CameraScanButton onScan={handleScan} continuous disabled={scanning} />
          <Button type="button" size="sm" variant="outline" className="min-h-10" disabled={!scanCode.trim() || scanning} onClick={() => void handleScan()}>
            {scanning ? "Looking up…" : "Add scan"}
          </Button>
        </div>
      </Field>
      </FieldGroup>
      <FieldGroup title="Items" cols={1} className="min-w-0 [&_[role=combobox]]:h-auto [&_[role=combobox]]:min-h-10 [&_[role=combobox]]:min-w-0 [&_[role=combobox]>span]:line-clamp-2 [&_[role=combobox]>span]:whitespace-normal">
      <LineEditor<NewLine>
        lines={form.lines}
        onChange={(l) => set("lines", l)}
        blank={() => ({ variant_id: null, lot_no: "", requested_qty: "" })}
        addLabel="Add item"
        columns={[
          {
            label: "Item / SKU",
            // A long name takes two lines, so the size shows and the quantity stays inside the card.
            width: "min-w-[14rem]",
            render: (l, u) => (
              <VariantPicker
                value={l.variant_id}
                selectedLabel={l.label}
                locationId={form.from_location_id}
                onChange={(v) =>
                  u({
                    variant_id: v?.id ?? null,
                    label: v?.label,
                    uom: v?.uom,
                    available: v?.stock?.available,
                  })
                }
              />
            ),
          },
          {
            label: "Free at source",
            width: "w-24",
            align: "right",
            render: (l) => (l.available !== undefined ? qty(l.available, l.uom) : "—"),
          },
          {
            label: "Lot / size",
            width: "w-28",
            render: (l, u) => (
              <Input
                className="h-9"
                value={l.lot_no}
                onChange={(e) => u({ lot_no: e.target.value })}
                placeholder="any"
              />
            ),
          },
          {
            label: "Requested qty",
            width: "w-36",
            align: "right",
            render: (l, u) => (
              <NumberStepper
                uom={l.uom}
                min={0}
                value={l.requested_qty}
                onChange={(v) => u({ requested_qty: v })}
              />
            ),
          },
          {
            label: "No labels yet",
            width: "w-28",
            render: (l, u) => (
              <Checkbox aria-label="Send without labels" title="Send pieces waiting for labels; label them where they arrive" checked={!!l.unlabelled} onCheckedChange={(v) => u({ unlabelled: v === true })} />
            ),
          },
        ]}
      />
      </FieldGroup>
      <FieldGroup title="Date and note" cols={2}>
        <Field label="Required date">
          <DateInput value={form.required_date} onChange={(v) => set("required_date", v)} presets={["today", "+7", "+15"]} />
        </Field>
      <Field label="Note" className="sm:col-span-2">
        <Textarea rows={2} value={form.remarks} onChange={(e) => set("remarks", e.target.value)} />
      </Field>
      </FieldGroup>
      <FieldGroup title="More details" collapsible summary={form.priority === "normal" ? "Normal priority" : form.priority} cols={1}>
        <Field label="Priority">
          <SegmentedControl
            value={form.priority}
            onChange={(v) => set("priority", v)}
            ariaLabel="Priority"
            options={[
              { value: "normal", label: "Normal" },
              { value: "high", label: "High" },
              { value: "urgent", label: "Urgent" },
            ]}
          />
        </Field>
      </FieldGroup>
    </FormDialog>
  );
}

export function TransferDrawer({
  id,
  onClose,
  onChanged,
}: {
  id: number | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { can, user } = useAuth();
  const { data: t, loading, error, reload } = useRecord<TDetail>("/transfers", id);
  const [mode, setMode] = useState<"dispatch" | "receive" | "resolve" | "cancel" | "transport" | "return_to_source" | "dispose_damaged" | null>(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const refresh = () => {
    void reload();
    onChanged();
  };
  const mine = (locId: number) =>
    !!user?.all_locations || (user?.locations ?? []).some((l) => l.id === locId);

  const totalValue = t?.total_value ?? 0;
  const threshold = t?.eway_threshold ?? 50000;
  const overThresholdMissingEwb =
    t !== null &&
    t !== undefined &&
    t.status !== "cancelled" &&
    (t.eway_missing ?? (totalValue > threshold && !t.ewb_no));
  const openDamagedLines = (t?.lines ?? []).filter((l) => (l.open_damaged_qty ?? Math.max(0, l.damaged_qty - (l.damaged_cleared_qty ?? 0))) > 0);
  const canDispatch = !!t && t.status !== "cancelled" && t.lines.some((line) => line.requested_qty - line.dispatched_qty > 0.0004)
    && t.approval?.status !== "pending_approval" && can("stock.transfer") && mine(t.from_location_id);
  const canReturnSource = !!t && ["dispatched", "part_received"].includes(t.status) && (can("stock.transfer") || can("stock.receive")) && (mine(t.from_location_id) || mine(t.to_location_id));
  const canDisposeDamaged = !!t && openDamagedLines.length > 0 && can(["stock.approve", "stock.adjust", "stock.receive"]) && mine(t.to_location_id);

  const onPhotoUpload = async (file: File | null) => {
    if (!t || !file) return;
    setUploadingPhoto(true);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("caption", "Damaged in transit");
      await apiUpload(`/transfers/${t.id}/damage-photo`, form);
      toast.success("Damage photo uploaded");
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setUploadingPhoto(false);
    }
  };

  const lineSum = (value: (line: TLine) => number) => (t?.lines ?? []).reduce((sum, line) => sum + Number(value(line) ?? 0), 0);
  const moved = (field: "requested" | "dispatched" | "received") => formatTransferUom(t?.qty_by_uom, field, lineSum((line) => line[`${field}_qty`]));
  const byUnit = (value: (line: TLine) => number) => {
    const sums = new Map<string, number>();
    for (const line of t?.lines ?? []) sums.set(line.uom, (sums.get(line.uom) ?? 0) + Number(value(line) ?? 0));
    return [...sums].filter(([, amount]) => amount > 0).map(([uom, amount]) => qty(amount, uom)).join(" + ");
  };
  const onTheWay = byUnit((line) => line.in_transit_qty);
  const damaged = byUnit((line) => line.damaged_qty);
  const lost = byUnit((line) => line.lost_qty ?? 0);
  const problems = [damaged && `${damaged} damaged`, lost && `${lost} lost`].filter(Boolean).join(" · ");

  const step = t ? transferNextStep(t) : null;
  const stepButton = step?.action === "dispatch" && canDispatch
    ? <Button size="sm" onClick={() => setMode("dispatch")}><Truck className="h-4 w-4" /> Dispatch</Button>
    : step?.action === "receive" && t && can("stock.receive") && mine(t.to_location_id)
      ? <Button size="sm" onClick={() => setMode("receive")}><PackageCheck className="h-4 w-4" /> Receive</Button> : null;

  const stage = t?.status === "received" ? 3 : ["dispatched", "part_received"].includes(t?.status ?? "") ? 2 : t?.status === "approved" ? 1 : 0;
  const stages: Step[] = [
    { key: "request", title: "Requested", state: "todo", detail: t?.created_at && formatDate(t.created_at) },
    { key: "approve", title: "Approved", state: "todo", detail: t?.approval?.decided_at && formatDate(t.approval.decided_at) },
    { key: "dispatch", title: "Dispatched", state: "todo", detail: t?.dispatched_at && formatDate(t.dispatched_at) },
    { key: "receive", title: "Received", state: "todo", detail: t?.received_at && formatDate(t.received_at) },
  ];
  stages.forEach((entry, index) => {
    if (entry.key === "approve" && !t?.approval && t?.status !== "approved") entry.state = "skipped";
    else if (index < stage || (index === stage && t?.status === "received")) entry.state = "done";
    else if (index === stage) entry.state = t?.status === "cancelled" ? "stopped" : "current";
  });

  return (
    <RecordDrawer
      next={step && <NextStepBanner step={step} action={stepButton} />}
      open={id !== null}
      onOpenChange={(o) => !o && onClose()}
      loading={loading}
      error={error}
      wide
      title={t?.transfer_no ?? "Transfer"}
      icon={Truck}
      eyebrow={t && "Stock transfer"}
      facts={t ? [
        { icon: CalendarDays, label: "Required by", value: formatDate(t.required_date) },
        ...(t.requested_by_name ? [{ icon: UserRound, label: "Requested by", value: t.requested_by_name }] : []),
        ...(t.priority && t.priority !== "normal" ? [{ icon: Flag, label: "Priority", value: statusLabel(t.priority) }] : []),
        ...(t.vehicle_no ? [{ icon: Truck, label: "Vehicle", value: t.vehicle_no }] : []),
      ] : undefined}
      figures={t ? [
        { label: "Requested", value: moved("requested"), sub: `${t.lines.length} ${t.lines.length === 1 ? "item" : "items"}`, icon: ClipboardList },
        { label: "Dispatched", value: moved("dispatched"), sub: onTheWay ? `${onTheWay} in transit` : "nothing in transit", icon: Truck },
        { label: "Received", value: moved("received"), sub: problems || "no damage or loss", tone: problems ? "warn" : "default", icon: PackageCheck },
        { label: "Value", value: inr(totalValue), sub: "at average cost", icon: IndianRupee },
      ] : undefined}
      side={t && <>
        <Panel title="Details">
          <Facts cols={2} items={[
            ["Dispatched", t.dispatched_at ? [formatDateTime(t.dispatched_at), t.dispatched_by_name].filter(Boolean).join(" · ") : null],
            ["Received", t.received_at ? [formatDateTime(t.received_at), t.received_by_name].filter(Boolean).join(" · ") : null],
            ["Transporter", t.transporter],
            ["E-way bill", t.ewb_no ? <span className="font-mono">{t.ewb_no}{t.ewb_date ? ` (${formatDate(t.ewb_date)})` : ""}</span> : null],
          ]} />
        </Panel>
        {(t.remarks || t.proof_note) && <Panel title="Notes">
          <div className="space-y-2 whitespace-pre-wrap text-sm">
            {t.remarks && <p>{t.remarks}</p>}
            {t.proof_note && <p><span className="text-muted-foreground">On receipt:</span> {t.proof_note}</p>}
          </div>
        </Panel>}
      </>}
      badge={t && <StatusBadge value={t.status} />}
      subtitle={
        t && (
          <span className="flex items-center gap-1">
            {t.from_name} <ArrowRight className="h-3.5 w-3.5" /> {t.to_name}
          </span>
        )
      }
      actions={<>
{t && can("stock.transfer") && <Button size="sm" variant="outline" disabled={!["requested", "approved"].includes(t.status)} title={!["requested", "approved"].includes(t.status) ? "Dispatched transfers cannot be edited. Use receipt and discrepancy correction actions; transport details remain editable." : undefined} asChild={["requested", "approved"].includes(t.status)}>{["requested", "approved"].includes(t.status) ? <Link to={`/inventory/transfers/${t.id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link> : <><Pencil className="h-4 w-4" /> Edit</>}</Button>}
{canDispatch && step?.action !== "dispatch" && <Button size="sm" variant="outline" onClick={() => setMode("dispatch")}><Truck className="h-4 w-4" /> Dispatch</Button>}
{(t) && <RowActionsMenu ariaLabel="Record actions">{t && (<>{!["received", "cancelled"].includes(t.status) &&
              can("stock.transfer") &&
              mine(t.from_location_id) && (<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => setMode("transport")}>
                  <FileEdit className="h-4 w-4" /> Transport and e-way bill
                </Button></DropdownMenuItem>)}
<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left"
              size="sm"
              variant="ghost"
              onClick={() => openPrintPreview(`/print/transfers/${t.id}`, t.transfer_no)}
            >
              <Printer className="h-4 w-4" /> Print transfer note
            </Button></DropdownMenuItem>
{["dispatched", "part_received"].includes(t.status) &&
              can(["stock.approve", "stock.adjust"]) &&
              mine(t.to_location_id) && (<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => setMode("resolve")}>
                  <ShieldAlert className="h-4 w-4" /> Resolve discrepancy
                </Button></DropdownMenuItem>)}
{canReturnSource && <DropdownMenuItem onSelect={() => setMode("return_to_source")}>Return to source</DropdownMenuItem>}
{canDisposeDamaged && <DropdownMenuItem onSelect={() => setMode("dispose_damaged")}>Resolve damaged stock</DropdownMenuItem>}
{["requested", "approved"].includes(t.status) && can("stock.transfer") && (<DropdownMenuItem asChild><Button className="h-auto w-full justify-start whitespace-normal text-left" size="sm" variant="ghost" onClick={() => setMode("cancel")}>
                <Ban className="h-4 w-4" /> Cancel
              </Button></DropdownMenuItem>)}</>)}</RowActionsMenu>}
</>}
    >
      {t && (
        <>
          {t.approval?.status === "pending_approval" && (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-warning/30 bg-warning/10 p-3 text-xs text-foreground">
              <p>
                <span className="font-semibold">Waiting for approval</span> ({t.approval.request_no}). It can be dispatched once an
                approver agrees.
              </p>
              <Button size="sm" variant="outline" asChild>
                <Link to={generatePath("/settings/approvals/:id", { id: String(t.approval.id) })}>Open request</Link>
              </Button>
            </div>
          )}
          {t.approval && t.approval.status !== "pending_approval" && t.approval.status !== "cancelled" && (
            <p className="rounded bg-muted px-3 py-2 text-xs text-muted-foreground">
              {t.approval.status === "approved" ? "Approved" : "Not approved"}
              {t.approval.decided_by_name ? ` by ${t.approval.decided_by_name}` : ""}
              {t.approval.decided_at ? ` · ${formatDateTime(t.approval.decided_at)}` : ""}
              {t.approval.decision_note ? ` · ${t.approval.decision_note}` : ""}
            </p>
          )}
          {overThresholdMissingEwb && (
            <div className="flex items-start justify-between gap-3 rounded-lg border border-warning/30 bg-warning/10 p-3 text-xs text-foreground">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                <div>
                  <p className="font-semibold">
                    E-way bill required: transfer value ({inr(totalValue)}) exceeds {inr(threshold)}
                  </p>
                  <p className="mt-0.5 text-muted-foreground">
                    This transfer has no e-way bill number. Get the 12-digit number and enter it here
                    before the goods go by road.
                  </p>
                </div>
              </div>
              {!["received", "cancelled"].includes(t.status) &&
                can("stock.transfer") &&
                mine(t.from_location_id) && (
                  <Button size="sm" variant="outline" onClick={() => setMode("transport")}>
                    Add e-way bill
                  </Button>
                )}
            </div>
          )}

          <Pipeline title="Transfer progress" label="Transfer progress" steps={stages} />
          <DrawerSection title="Items">
            <MiniTable
              rows={t.lines}
              columns={[
                {
                  label: "Item",
                  render: (l) => (
                    <span>
                      {l.item_name}
                      {l.size ? ` · ${l.size}` : ""}
                      <span className="block font-mono text-xs text-muted-foreground">
                        {l.variant_sku}
                        {l.lot_no ? ` · lot ${l.lot_no}` : ""}
                        {l.hsn_code ? ` · HSN ${l.hsn_code}` : ""}
                      </span>
                    </span>
                  ),
                },
                { label: "Requested", align: "right", render: (l) => qty(l.requested_qty, l.uom) },
                { label: "Dispatched", align: "right", render: (l) => qty(l.dispatched_qty, l.uom) },
                { label: "Received", align: "right", render: (l) => qty(l.received_qty, l.uom) },
                {
                  label: "Damaged / lost / ret.",
                  align: "right",
                  render: (l) => (
                    <span className="text-xs">
                      {l.damaged_qty > 0 && <span className="block text-warning">{qty(l.damaged_qty, l.uom)} dmg{(l.damaged_cleared_qty ?? 0) > 0 ? ` (${qty(l.open_damaged_qty ?? Math.max(0, l.damaged_qty - (l.damaged_cleared_qty ?? 0)), l.uom)} open)` : ""}</span>}
                      {(l.lost_qty ?? 0) > 0 && <span className="block text-destructive">{qty(l.lost_qty!, l.uom)} lost</span>}
                      {(l.returned_qty ?? 0) > 0 && <span className="block text-muted-foreground">{qty(l.returned_qty!, l.uom)} returned</span>}
                      {l.damaged_qty === 0 && (l.lost_qty ?? 0) === 0 && (l.returned_qty ?? 0) === 0 && "—"}
                    </span>
                  ),
                },
                {
                  label: "In transit",
                  align: "right",
                  render: (l) => (l.in_transit_qty ? <strong>{qty(l.in_transit_qty, l.uom)}</strong> : "—"),
                },
                {
                  label: "Avg cost",
                  align: "right",
                  render: (l) => (l.unit_cost !== null && l.unit_cost !== undefined ? inr(l.unit_cost) : "—"),
                },
                {
                  label: "Value",
                  align: "right",
                  render: (l) => (l.line_value !== undefined ? inr(l.line_value) : "—"),
                },
              ]}
            />
          </DrawerSection>
          {t.damage_dispositions && t.damage_dispositions.length > 0 && (
            <DrawerSection title="Damaged stock resolutions">
              <MiniTable
                rows={t.damage_dispositions}
                columns={[
                  { label: "When", render: (d) => formatDateTime(d.created_at) },
                  { label: "Item", render: (d) => d.item_name },
                  { label: "Action", render: (d) => <StatusBadge value={d.status} label={d.action.replace(/_/g, " ")} /> },
                  { label: "Qty", align: "right", render: (d) => qty(d.qty, d.uom) },
                  { label: "Reason", render: (d) => d.reason ?? "—" },
                  { label: "Return transfer", render: (d) => d.return_transfer_id ? <Link className="text-primary hover:underline" to={`/inventory/transfers/${d.return_transfer_id}`}>{d.return_transfer_no}</Link> : "—" },
                ]}
              />
            </DrawerSection>
          )}
          {((t.photos && t.photos.length > 0) || (!["requested", "cancelled"].includes(t.status) && can(["stock.receive", "stock.transfer"]))) && (
            <DrawerSection title="Transit & damage photos">
              <div className="space-y-2">
                {can(["stock.receive", "stock.transfer"]) && (
                  <label className={`${buttonVariants({ variant: "outline", size: "sm" })} cursor-pointer`}>
                    <Camera className="h-3.5 w-3.5" /> {uploadingPhoto ? "Uploading…" : "Upload damage photo"}
                    <input type="file" accept="image/*" className="hidden" disabled={uploadingPhoto} onChange={(e) => { void onPhotoUpload(e.target.files?.[0] ?? null); e.currentTarget.value = ""; }} />
                  </label>
                )}
                {t.photos && t.photos.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {t.photos.map((p) => (
                      <a key={p.id} href={p.url} target="_blank" rel="noreferrer" className="rounded border px-2.5 py-1 text-xs text-primary hover:underline">
                        {p.original_name}{p.caption ? ` · ${p.caption}` : ""}
                      </a>
                    ))}
                  </div>
                )}
              </div>
            </DrawerSection>
          )}
          <Checks
            items={[
              "Stock on the way cannot be used at either location.",
              "If less arrives or something is lost, record what happened to it.",
              "Goods above ₹50,000 need a 12-digit e-way bill number to go by road.",
            ]}
          />
        </>
      )}
      {t && mode === "dispatch" && (
        <DispatchDialog
          transfer={t}
          onClose={() => setMode(null)}
          onDone={() => {
            setMode(null);
            refresh();
          }}
        />
      )}
      {t && mode === "transport" && (
        <TransportDialog
          transfer={t}
          onClose={() => setMode(null)}
          onDone={() => {
            setMode(null);
            refresh();
          }}
        />
      )}
      {t && mode === "receive" && (
        <QtyDialog
          title={`Receive ${t.transfer_no}`}
          submit="Receive"
          damaged
          transferId={t.id}
          lines={t.lines
            .filter((l) => l.in_transit_qty > 0)
            .map((l) => ({
              id: l.id,
              variant_id: l.variant_id,
              label: l.item_name + (l.size ? ` · ${l.size}` : ""),
              uom: l.uom,
              default: l.pieces?.some((p) => p.status === "in_transit") ? 0 : l.in_transit_qty,
              transitCodes: l.pieces?.filter((p) => p.status === "in_transit").map((p) => p.code),
              lot: l.lot_no,
              hint: `in transit ${qty(l.in_transit_qty, l.uom)}; type more if more came`,
              max: l.pieces?.length ? l.in_transit_qty : undefined,
            }))}
          scan
          note="Received goes into stock here; damaged is held for checking; anything missing stays in transit until resolved."
          onClose={() => setMode(null)}
          extraLabel="Proof / note"
          onSubmit={async (vals, extra, key) => {
            const r = await api.post(
              `/transfers/${t.id}/receive`,
              {
                proof_note: extra || null,
                lines: vals.map((v) => ({
                  line_id: v.id,
                  received_qty: v.qty,
                  damaged_qty: v.damaged || 0,
                  piece_codes: v.pieceCodes?.length ? v.pieceCodes : undefined,
                  damaged_piece_codes: v.damagedPieceCodes?.length ? v.damagedPieceCodes : undefined,
                })),
              },
              { idempotencyKey: key },
            );
            refresh();
            return r;
          }}
        />
      )}
      {t && (mode === "resolve" || mode === "cancel" || mode === "return_to_source") && (
        <ReasonDialog
          title={
            mode === "resolve"
              ? `Write off what is still in transit on ${t.transfer_no}`
              : mode === "return_to_source"
                ? `Return in-transit stock to ${t.from_name}`
                : `Cancel ${t.transfer_no}`
          }
          submit={mode === "resolve" ? "Write off transit loss" : mode === "return_to_source" ? "Return to source" : "Cancel transfer"}
          onClose={() => setMode(null)}
          onSubmit={async (reason, key) => {
            const r =
              mode === "resolve"
                ? await api.post(`/transfers/${t.id}/resolve`, { reason }, { idempotencyKey: key })
                : mode === "return_to_source"
                  ? await api.post(`/transfers/${t.id}/return-to-source`, { reason }, { idempotencyKey: key })
                  : await api.post(`/transfers/${t.id}/cancel`, { reason });
            refresh();
            return r;
          }}
        />
      )}
      {t && mode === "dispose_damaged" && (
        <DisposeDamageDialog
          transfer={t}
          lines={openDamagedLines}
          onClose={() => setMode(null)}
          onDone={() => {
            setMode(null);
            refresh();
          }}
        />
      )}
    </RecordDrawer>
  );
}

function DisposeDamageDialog({
  transfer,
  lines,
  onClose,
  onDone,
}: {
  transfer: TDetail;
  lines: TLine[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [lineId, setLineId] = useState<string>(lines[0] ? String(lines[0].id) : "");
  const chosen = lines.find((l) => String(l.id) === lineId) ?? lines[0];
  const openDmg = chosen ? (chosen.open_damaged_qty ?? Math.max(0, chosen.damaged_qty - (chosen.damaged_cleared_qty ?? 0))) : 0;
  const [action, setAction] = useState<"restock" | "write_off" | "return_to_source">("restock");
  const [dispQty, setDispQty] = useState(String(openDmg));
  const [reason, setReason] = useState("");
  const [pieceCodes, setPieceCodes] = useState("");
  const requiresCodes = chosen?.pieces?.some((p) => p.status === "quarantine" && p.location_id === transfer.to_location_id);
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Resolve damaged stock — ${transfer.transfer_no}`}
      size="sm"
      submitLabel="Confirm disposition"
      disabled={!chosen || !(Number(dispQty) > 0) || Number(dispQty) > openDmg || !reason.trim() || (!!requiresCodes && !pieceCodes.trim())}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(
          `/transfers/${transfer.id}/dispose-damaged`,
          { line_id: chosen!.id, action, qty: Number(dispQty), reason: reason.trim(), piece_codes: pieceCodes.trim().split(/[\s,;]+/).filter(Boolean) },
          { idempotencyKey },
        );
        onDone();
        return r;
      }}
    >
      <Field label="Line" required>
        <NativeSelect value={lineId} onChange={(value) => {
          setLineId(value);
          setPieceCodes("");
          const next = lines.find((l) => String(l.id) === value);
          if (next) setDispQty(String(next.open_damaged_qty ?? Math.max(0, next.damaged_qty - (next.damaged_cleared_qty ?? 0))));
        }} options={lines.map((l) => ({ value: l.id, label: `${l.item_name}${l.size ? ` · ${l.size}` : ""} (${qty(l.open_damaged_qty ?? Math.max(0, l.damaged_qty - (l.damaged_cleared_qty ?? 0)), l.uom)})` }))} />
      </Field>
      <Field label="Action" required>
        <ChoiceChips
          value={action}
          onChange={(value) => setAction(String(value) as typeof action)}
          options={[
            { value: "restock", label: "Restock into destination usable stock" },
            { value: "return_to_source", label: `Return to source (${transfer.from_name})` },
            { value: "write_off", label: "Write off (requires approval if over limit)" },
          ]}
        />
      </Field>
      <Field label="Quantity" required hint={chosen ? `Open damaged: ${qty(openDmg, chosen.uom)}` : undefined}>
        <NumberStepper value={dispQty} onChange={setDispQty} uom={chosen?.uom ?? "pc"} max={openDmg} />
      </Field>
      {requiresCodes && (
        <Field label="Damaged piece codes" required>
          <Textarea value={pieceCodes} onChange={(e) => setPieceCodes(e.target.value)} rows={2} />
        </Field>
      )}
      <Field label="Reason" required>
        <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Checked & ok / crushed corner / returned for repair" />
      </Field>
      {action === "return_to_source" && <p className="text-sm text-muted-foreground">Confirm that {transfer.from_name} has taken custody. The stock remains in quarantine there.</p>}
    </FormDialog>
  );
}

function DispatchDialog({
  transfer,
  onClose,
  onDone,
}: {
  transfer: TDetail;
  onClose: () => void;
  onDone: () => void;
}) {
  const lines = transfer.lines
    .filter((l) => l.requested_qty - l.dispatched_qty > 0.0004 || transfer.status === "requested" || transfer.status === "approved")
    .map((l) => {
      const remaining = Math.max(0, +(l.requested_qty - l.dispatched_qty).toFixed(3));
      const available = Math.max(0, l.source_available);
      return {
        id: l.id,
        label: l.item_name + (l.size ? ` · ${l.size}` : ""),
        uom: l.uom,
        barcode_per_piece: !!l.barcode_per_piece,
        remaining,
        available,
        hint: `requested ${qty(remaining, l.uom)} · free ${qty(available, l.uom)}`,
        lot: l.lot_no,
        unit_cost: l.unit_cost ?? 0,
      };
    });
  const [vals, setVals] = useState(
    lines.map((l) => ({ id: l.id, qty: String(l.remaining), lot: l.lot ?? "", splits: [] as { lot_no: string; qty: string }[], pieceCodes: "", bulkAssign: false })),
  );
  const [transporter, setTransporter] = useState(transfer.transporter ?? "");
  const [vehicleNo, setVehicleNo] = useState(transfer.vehicle_no ?? "");
  const [ewbNo, setEwbNo] = useState(transfer.ewb_no ?? "");
  const [ewbDate, setEwbDate] = useState(transfer.ewb_date ?? "");
  const [note, setNote] = useState("");

  const effectiveQty = (v: typeof vals[number]) =>
    v.splits.length ? v.splits.reduce((s, sp) => s + (Number(sp.qty) || 0), 0) : Number(v.qty || 0) || 0;

  const shortLines = lines
    .map((l, i) => ({ line: l, entered: vals[i] ? effectiveQty(vals[i]) : 0 }))
    .filter((x) => x.entered > x.line.available + 0.0004);
  const partialLines = lines
    .map((l, i) => ({ line: l, entered: vals[i] ? effectiveQty(vals[i]) : 0 }))
    .filter((x) => x.entered < x.line.remaining - 0.0004);

  const dispatchValue = lines.reduce(
    (sum, l, i) => sum + (vals[i] ? effectiveQty(vals[i]) : 0) * (l.unit_cost || 0),
    0,
  );
  const threshold = transfer.eway_threshold ?? 50000;
  const ewbWarn = dispatchValue > threshold && !ewbNo.trim();

  const confirmBody = shortLines.length
    ? `Only ${shortLines.map((x) => `${qty(x.line.available, x.line.uom)} of ${x.line.label}`).join(", ")} available — attempting to dispatch more will be refused.`
    : partialLines.length
      ? `Partial dispatch: ${partialLines.map((x) => `${qty(x.entered, x.line.uom)} of ${qty(x.line.remaining, x.line.uom)} for ${x.line.label} (${qty(+(x.line.remaining - x.entered).toFixed(3), x.line.uom)} will remain open)`).join("; ")}.`
      : "The entered quantities will leave the source location and enter stock in transit.";

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Dispatch ${transfer.transfer_no}`} confirmSubmit={{ title: (`Dispatch ${transfer.transfer_no}`) + "?", body: confirmBody, confirmLabel: "Dispatch" }}
      size="xl"
      submitLabel="Dispatch"
      description="You send it now. The stock leaves this location and is on the way until it is received."
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post(
          `/transfers/${transfer.id}/dispatch`,
          {
            note: note.trim() || null,
            transporter: transporter.trim() || null,
            vehicle_no: vehicleNo.trim().toUpperCase() || null,
            ewb_no: ewbNo.trim() || null,
            ewb_date: ewbDate || null,
            lines: vals.map((v) => ({
              line_id: v.id,
              dispatched_qty: effectiveQty(v),
              lot_no: v.splits.length ? null : (v.lot || null),
              splits: v.splits.length ? v.splits.map((s) => ({ lot_no: s.lot_no.trim(), qty: Number(s.qty) || 0 })).filter((s) => s.qty > 0) : undefined,
              piece_codes: v.pieceCodes.trim() ? v.pieceCodes.split(/[\s,;]+/).filter(Boolean) : undefined,
              bulk_assign: v.bulkAssign || undefined,
            })),
          },
          { idempotencyKey },
        );
        onDone();
        return r;
      }}
    >
      {shortLines.length > 0 && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-semibold">Not enough stock at source to dispatch the full requested quantity</p>
            <p>
              {shortLines
                .map((x) => `${x.line.label}: only ${qty(x.line.available, x.line.uom)} available (${qty(x.entered, x.line.uom)} entered, ${qty(+(x.entered - x.line.available).toFixed(3), x.line.uom)} short)`)
                .join(" · ")}.
              {" "}Reduce the dispatch quantity to what is available to send a partial shipment.
            </p>
          </div>
        </div>
      )}
      {shortLines.length === 0 && partialLines.length > 0 && (
        <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 p-3 text-xs text-foreground">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <p>
            Partial dispatch:{" "}
            {partialLines
              .map((x) => `${x.line.label} (${qty(x.entered, x.line.uom)} of ${qty(x.line.remaining, x.line.uom)} requested; ${qty(+(x.line.remaining - x.entered).toFixed(3), x.line.uom)} omitted)`)
              .join(" · ")}.
          </p>
        </div>
      )}
      {ewbWarn && (
        <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 p-3 text-xs text-foreground">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <div>
            <p className="font-semibold">
              Dispatch value ({inr(dispatchValue)}) exceeds {inr(threshold)} without an E-Way Bill number
            </p>
            <p className="text-warning">
              Enter the 12-digit e-way bill number below, or add it on the transfer before the vehicle leaves.
            </p>
          </div>
        </div>
      )}

      <MiniTable
        rows={lines}
        columns={[
          {
            label: "Item",
            render: (l) => {
              const i = lines.indexOf(l);
              return (
                <div className="space-y-1">
                  <span>{l.label}</span>
                  {l.hint && <span className="block text-xs text-muted-foreground">{l.hint}</span>}
                  {l.barcode_per_piece && (
                    <>
                      <div className="flex min-w-0 items-start gap-2">
                        <Textarea className="min-w-0 flex-1 text-xs font-mono" aria-label={`Piece codes — ${l.label}`} placeholder="Scan piece codes" rows={2}
                          disabled={vals[i].bulkAssign} value={vals[i].pieceCodes}
                          onChange={(e) => setVals(vals.map((v, j) => (j === i ? { ...v, pieceCodes: e.target.value } : v)))} />
                        <CameraScanButton continuous disabled={vals[i].bulkAssign} onScan={(code) => {
                          setVals((prev) => prev.map((v, j) => j === i && !v.bulkAssign
                            ? { ...v, pieceCodes: [v.pieceCodes.trimEnd(), code].filter(Boolean).join("\n") }
                            : v));
                        }} />
                      </div>
                      {transfer.from_type === "warehouse" && (
                        <label className="flex items-center gap-2 text-xs">
                          <Checkbox checked={vals[i].bulkAssign} onCheckedChange={(checked) => setVals(vals.map((v, j) => j === i ? { ...v, bulkAssign: checked === true, pieceCodes: "" } : v))} />
                          Assign oldest eligible pieces
                        </label>
                      )}
                    </>
                  )}
                  {vals[i].splits.length > 0 && (
                    <div className="space-y-1 pt-1">
                      {vals[i].splits.map((sp, si) => (
                        <div key={si} className="flex items-center gap-1">
                          <Input className="h-7 w-28 text-xs" placeholder="Lot / roll" value={sp.lot_no}
                            onChange={(e) => setVals(vals.map((v, j) => j === i ? { ...v, splits: v.splits.map((x, k) => k === si ? { ...x, lot_no: e.target.value } : x) } : v))} />
                          <Input className="h-7 w-20 text-xs" type="number" min="0" step="0.001" value={sp.qty}
                            onChange={(e) => setVals(vals.map((v, j) => j === i ? { ...v, splits: v.splits.map((x, k) => k === si ? { ...x, qty: e.target.value } : x) } : v))} />
                          <Button type="button" size="icon" variant="ghost" className="h-7 w-7" onClick={() => setVals(vals.map((v, j) => j === i ? { ...v, splits: v.splits.filter((_, k) => k !== si) } : v))}>
                            <Trash2 className="h-3 w-3" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            },
          },
          {
            label: "Lot / split",
            width: "w-36",
            render: (l) => {
              const i = lines.indexOf(l);
              return (
                <div className="flex items-center gap-1">
                  {vals[i].splits.length === 0 && (
                    <Input
                      className="h-8"
                      value={vals[i].lot}
                      placeholder="Auto"
                      onChange={(e) =>
                        setVals(vals.map((v, j) => (j === i ? { ...v, lot: e.target.value } : v)))
                      }
                    />
                  )}
                  <Button type="button" size="icon" variant="outline" className="h-8 w-8 shrink-0" title="Split across lots"
                    onClick={() => setVals(vals.map((v, j) => j === i ? { ...v, splits: [...v.splits, { lot_no: v.lot || "", qty: v.splits.length ? "0" : v.qty }] } : v))}>
                    <Split className="h-3.5 w-3.5" />
                  </Button>
                </div>
              );
            },
          },
          {
            label: "Qty",
            width: "w-36",
            align: "right",
            render: (l) => {
              const i = lines.indexOf(l);
              return vals[i].splits.length > 0 ? (
                <span className="font-semibold tabular-nums">{qty(effectiveQty(vals[i]), l.uom)}</span>
              ) : (
                <NumberStepper
                  uom={l.uom}
                  min={0}
                  value={vals[i].qty}
                  onChange={(val) =>
                    setVals(vals.map((v, j) => (j === i ? { ...v, qty: val } : v)))
                  }
                />
              );
            },
          },
          {
            label: "Est. value",
            align: "right",
            render: (l) => {
              const i = lines.indexOf(l);
              const v = effectiveQty(vals[i]) * (l.unit_cost || 0);
              return v > 0 ? inr(v) : "—";
            },
          },
        ]}
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Transporter">
          <Input
            value={transporter}
            onChange={(e) => setTransporter(e.target.value)}
            placeholder="e.g. Own Tempo / KPN Parcel"
          />
        </Field>
        <Field label="Vehicle no">
          <CodeInput
            length={15}
            value={vehicleNo}
            onChange={setVehicleNo}
            extra="- "
            placeholder="e.g. TN-47-AB-1234"
          />
        </Field>
        <Field label="E-way bill no (12 digits)" hint={dispatchValue > 0 ? `Est. value ${inr(dispatchValue)}` : undefined}>
          <CodeInput digitsOnly length={12} value={ewbNo} onChange={setEwbNo} placeholder="331009876543" />
        </Field>
        <Field label="E-way bill date">
          <DateInput value={ewbDate} onChange={setEwbDate} presets={["today", "yesterday"]} />
        </Field>
      </div>

      <Field label="Dispatch note">
        <Input value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
    </FormDialog>
  );
}

function TransportDialog({
  transfer,
  onClose,
  onDone,
}: {
  transfer: TDetail;
  onClose: () => void;
  onDone: () => void;
}) {
  const [transporter, setTransporter] = useState(transfer.transporter ?? "");
  const [vehicleNo, setVehicleNo] = useState(transfer.vehicle_no ?? "");
  const [ewbNo, setEwbNo] = useState(transfer.ewb_no ?? "");
  const [ewbDate, setEwbDate] = useState(transfer.ewb_date ?? "");

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Transport & E-Way Bill · ${transfer.transfer_no}`}
      description="Change the transporter, vehicle number and e-way bill number."
      submitLabel="Save transport details"
      onSubmit={async () => {
        const r = await api.put(`/transfers/${transfer.id}/transport`, {
          version: versionOf(transfer),
          transporter: transporter.trim() || null,
          vehicle_no: vehicleNo.trim().toUpperCase() || null,
          ewb_no: ewbNo.trim() || null,
          ewb_date: ewbDate || null,
        });
        onDone();
        return r;
      }}
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Transporter">
          <Input
            value={transporter}
            onChange={(e) => setTransporter(e.target.value)}
            placeholder="e.g. Own Tempo / KPN Parcel"
          />
        </Field>
        <Field label="Vehicle registration no">
          <CodeInput
            length={15}
            value={vehicleNo}
            onChange={setVehicleNo}
            extra="- "
            placeholder="e.g. TN-47-AB-1234"
          />
        </Field>
        <Field label="E-Way Bill no (12 digits)">
          <CodeInput digitsOnly length={12} value={ewbNo} onChange={setEwbNo} placeholder="331009876543" />
        </Field>
        <Field label="E-Way Bill date">
          <DateInput value={ewbDate} onChange={setEwbDate} presets={["today", "yesterday"]} />
        </Field>
      </div>
    </FormDialog>
  );
}

interface QtyLine {
  id: number;
  label: string;
  uom: string;
  default: number;
  /** For a scanned bundle tag or supplier barcode to find its line (brief v2 I8). */
  variant_id?: number;
  transitCodes?: string[];
  hint?: string;
  lot?: string;
  max?: number;
}
function QtyDialog({
  title,
  submit,
  lines,
  note,
  onClose,
  onSubmit,
  damaged = false,
  withLot = false,
  extraLabel = "Note",
  scan = false,
  transferId,
}: {
  scan?: boolean;
  transferId: number;
  title: string;
  submit: string;
  lines: QtyLine[];
  note: string;
  onClose: () => void;
  damaged?: boolean;
  withLot?: boolean;
  extraLabel?: string;
  onSubmit: (
    vals: { id: number; qty: string; damaged?: string; lot?: string; pieceCodes?: string[]; damagedPieceCodes?: string[] }[],
    extra: string,
    key: string,
  ) => Promise<unknown>;
}) {
  const [vals, setVals] = useState(
    lines.map((l) => ({ id: l.id, qty: String(l.default), damaged: "0", lot: l.lot ?? "", pieceCodes: [] as string[], damagedPieceCodes: [] as string[] })),
  );
  const [extra, setExtra] = useState("");
  // Counting by scan: a bundle tag adds its count, any other code one piece (or its pack). The first scan starts the count from zero.
  const [code, setCode] = useState("");
  const [scanned, setScanned] = useState(false);
  const [scanDamaged, setScanDamaged] = useState(false);
  const scanPending = useRef(false);
  const onScan = async (raw = code) => {
    const c = raw.trim();
    if (!c || scanPending.current) return;
    scanPending.current = true;
    setCode("");
    try {
      const r = (await api.get<{ type: string; code: string; variant_id: number | null; qty: number; label: string | null; lot_no?: string }>("/barcodes/lookup", { code: c, transfer_id: transferId })).data;
      const matches = lines.filter((l) => l.variant_id === r.variant_id && (r.type === "piece" ? l.transitCodes?.includes(r.code) : r.type === "roll" ? l.lot === r.lot_no : true));
      if (matches.length !== 1) {
        toast.error(matches.length > 1 ? "More than one transfer line matches. Scan its exact barcode or enter the count on its line." : `${r.label ?? c} is not on this transfer`);
        return;
      }
      const line = matches[0];
      const i = lines.indexOf(line);
      const add = r.type === "roll" ? (line.max ?? 0) : r.qty;
      const scannedCode = r.type === "piece" ? (r.code ?? c) : null;
      if (!scannedCode && line.transitCodes?.length) { toast.error("Scan the individual piece barcodes for this item."); return; }
      if (scannedCode && [...vals[i].pieceCodes, ...vals[i].damagedPieceCodes].includes(scannedCode)) {
        toast.info(`Piece ${scannedCode} was already scanned`);
        return;
      }
      const curQty = scanned ? Number(vals[i].qty || 0) : 0;
      const maxCap = lines[i].max;
      if (maxCap != null && curQty + Number(vals[i].damaged || 0) + add > maxCap + 0.0005) {
        toast.error(`${lines[i].label}: cannot exceed ${maxCap} in transit`);
        return;
      }
      setVals(vals.map((v, j) => {
        if (j !== i) return scanned ? v : { ...v, qty: "0" };
        return {
          ...v,
          qty: String(+(curQty + (scanDamaged ? 0 : add)).toFixed(3)),
          damaged: String(+(Number(v.damaged || 0) + (scanDamaged ? add : 0)).toFixed(3)),
          pieceCodes: scannedCode && !scanDamaged ? [...v.pieceCodes, scannedCode] : v.pieceCodes,
          damagedPieceCodes: scannedCode && scanDamaged ? [...v.damagedPieceCodes, scannedCode] : v.damagedPieceCodes,
        };
      }));
      setScanned(true);
      toast.success(r.type === "bundle_tag" ? `${c}: ${add} counted — check the bundle` : `${r.label}: +${add}`);
    } catch (e) { toast.error(errorMessage(e)); }
    finally { scanPending.current = false; }
  };
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={title} confirmSubmit={{ title: (title) + "?", body: "The entered transfer quantities will be received or their damaged/short quantities recorded.", confirmLabel: submit }}
      size={damaged || withLot ? "xl" : "lg"}
      submitLabel={submit}
      description={note}
      onSubmit={({ idempotencyKey }) => onSubmit(vals, extra, idempotencyKey)}
    >
      {scan && (
        <>
        <Field label="Count by scanning" hint="A bundle tag fills in its count; staff still check the bundle">
          <div className="flex min-w-0 items-center gap-2">
            <Input data-own-enter="" className="min-w-0 flex-1" value={code} onChange={(e) => setCode(e.target.value)} placeholder="Scan a bundle tag or a piece — Enter"
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void onScan(); } }} />
            <CameraScanButton onScan={onScan} continuous />
          </div>
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={scanDamaged} onCheckedChange={(checked) => setScanDamaged(checked === true)} />
          Scan as damaged
        </label>
        </>
      )}
      <MiniTable
        rows={lines}
        columns={[
          {
            label: "Item",
            render: (l) => (
              <span>
                {l.label}
                {l.hint && <span className="block text-xs text-muted-foreground">{l.hint}</span>}
              </span>
            ),
          },
          ...(withLot
            ? [
                {
                  label: "Lot / barcode",
                  width: "w-32",
                  render: (l: QtyLine) => {
                    const i = lines.indexOf(l);
                    return (
                      <Input
                        className="h-8"
                        value={vals[i].lot}
                        onChange={(e) =>
                          setVals(vals.map((v, j) => (j === i ? { ...v, lot: e.target.value } : v)))
                        }
                      />
                    );
                  },
                },
              ]
            : []),
          {
            label: damaged ? "Qty received" : "Qty",
            width: "w-36",
            align: "right",
            render: (l) => {
              const i = lines.indexOf(l);
              return (
                <NumberStepper
                  uom={l.uom}
                  min={0}
                  disabled={!!l.transitCodes?.length}
                  value={vals[i].qty}
                  onChange={(val) =>
                    setVals(vals.map((v, j) => (j === i ? { ...v, qty: val } : v)))
                  }
                />
              );
            },
          },
          ...(damaged
            ? [
                {
                  label: "Damaged / missing",
                  width: "w-36",
                  align: "right" as const,
                  render: (l: QtyLine) => {
                    const i = lines.indexOf(l);
                    return (
                      <NumberStepper
                        uom={l.uom}
                        min={0}
                        disabled={!!l.transitCodes?.length}
                        value={vals[i].damaged}
                        onChange={(val) =>
                          setVals(
                            vals.map((v, j) => (j === i ? { ...v, damaged: val } : v)),
                          )
                        }
                      />
                    );
                  },
                },
              ]
            : []),
        ]}
      />
      <Field label={extraLabel}>
        <Input value={extra} onChange={(e) => setExtra(e.target.value)} />
      </Field>
    </FormDialog>
  );
}
