import { useState, type ReactNode } from "react";
import { confirmAction } from "@/lib/confirm";
import { Link, useNavigate } from "react-router-dom";
import { AlertTriangle, ArrowLeftRight, Boxes, CalendarDays, CalendarX2, Check, CheckCircle2, Download, Eye, IndianRupee, Lock, MapPin, Pencil, Play, Plus, Printer, School, ShoppingBag, Smartphone, Store, Tent, Truck, X } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { Checks, DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { NextStepBanner, type NextStep } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { Pipeline, type Step } from "@/components/erp/Pipeline";
import { LocationSelect, SchoolSelect, VariantPicker } from "@/components/erp/Pickers";
import { DateInput, FieldGroup, NumberStepper, SegmentedControl } from "@/components/forms";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Field } from "@/components/raymond/Field";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { ownerSelfApproves } from "@/lib/permissions";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { openPrintPreview } from "@/lib/printPreview";
import { downloadStallSettlementCsv } from "./stallSettlementCsv";
import { errorMessage } from "@/lib/api/errors";
import { addDaysIso, formatDate, formatDateTime, inr, todayIso } from "@/lib/format";
import { qty, UOM_LONG } from "@/lib/units";
import type { CountsSummary } from "@/types/common";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";

interface StallRow {
  id: number;
  event_no: string;
  location_id: number;
  location_name: string;
  location_code: string;
  school_id: number;
  school_name: string;
  open_date: string;
  close_date: string | null;
  status: "planned" | "open" | "closing" | "closed";
  notes: string | null;
  sales_net: number;
  bills: number;
  stock_lines: number;
  return_transfer_id: number | null;
  version: number;
}

/** What a counter bill was paid with, and what came back through the counter (every tender is counted, returns come off). */
interface SalesTenders { cash: number; upi: number; card: number; voucher: number; advance: number; exchange: number; on_account: number }
interface SalesDay extends SalesTenders { day: string; bills: number; net: number; returns: number; return_docs: number; net_after_returns: number; tender_diff: number }
interface SalesTotals extends SalesTenders { bills: number; net: number; returns: number; return_docs: number; net_after_returns: number; tender_diff: number }
const TENDER_LABELS: [keyof SalesTenders, string][] = [["cash", "Cash"], ["upi", "UPI"], ["card", "Card"], ["voucher", "Voucher"], ["advance", "Advance"], ["exchange", "Exchange credit"], ["on_account", "On account"]];

interface ReconRow {
  variant_id: number;
  label: string;
  variant_sku: string;
  size: string | null;
  item_name: string;
  uom: string;
  item_type: string;
  opening: number;
  sent_in: number;
  sold: number;
  cut_out: number;
  cut_in: number;
  returned: number;
  other: number;
  on_hand: number;
  reserved: number;
  in_transit: number;
  quarantine: number;
  expected: number;
  ledger_diff: number;
}

interface ReconTotal {
  uom: string;
  opening: number;
  sent_in: number;
  sold: number;
  cut_out: number;
  cut_in: number;
  returned: number;
  other: number;
  on_hand: number;
  in_transit: number;
}

interface StallDetail {
  event: {
    id: number;
    event_no: string;
    location_id: number;
    location_name: string;
    location_code: string;
    location_active: boolean;
    location_created: boolean;
    school_id: number;
    school_name: string;
    school_code: string;
    open_date: string;
    close_date: string | null;
    status: "planned" | "open" | "closing" | "closed";
    notes: string | null;
    opened_by_name: string | null;
    closed_by_name: string | null;
    closed_at: string | null;
    return_transfer_id: number | null;
    return_transfer_no: string | null;
    close_note: string | null;
    version: number;
  };
  window: { from: string; to: string };
  reconciliation: { rows: ReconRow[]; totals: ReconTotal[]; ledger_ok: boolean };
  sales: {
    days: SalesDay[];
    totals: SalesTotals;
  };
  staff?: { user_id: number; name: string; role: string }[];
  transfers: {
    id: number;
    transfer_no: string;
    status: string;
    from_location_id: number;
    to_location_id: number;
    from_name: string;
    to_name: string;
    created_at: string;
    dispatched_at: string | null;
    received_at: string | null;
    line_count: number;
    items: string | null;
    direction: "in" | "out";
  }[];
  approval: {
    id: number;
    request_no: string;
    status: string;
    reason: string;
    payload: {
      diffs?: { variant_id: number; label: string; uom: string; book_qty: number; counted_qty: number; damaged_qty?: number; diff_qty: number }[];
      damaged?: { variant_id: number; label: string; uom: string; book_qty: number; damaged_qty: number }[];
      total_damaged?: number;
      damage_limit?: number;
      note?: string;
    } | null;
    requested_by: number;
    requested_by_name: string;
    decided_by_name: string | null;
    decision_note: string | null;
    created_at: string;
    decided_at: string | null;
    can_decide: boolean;
  } | null;
  return_transfer: { id: number; transfer_no: string; status: string; received_at: string | null } | null;
  can_close: boolean;
  preparation_pending: boolean;
  damage_approval_limit?: number;
}

/** An open stall is a stall that is selling: green, not the red of an open problem. */
const StallBadge = ({ status }: { status: string }) => status === "open" ? <StatusBadge value="active" label="Open" /> : <StatusBadge value={status} />;

const TABS = [
  ["", "All", "all"],
  ["live", "Live now", "live"],
  ["planned", "Planned", "planned"],
  ["closing", "Awaiting close approval", "closing"],
  ["closed", "Closed", "closed"],
] as const;

/** SC-03 Stalls & Live Counters — open a stall for a school, track sent / sold / cut / returned from the ledger, and close back to the warehouse. */
export default function Stalls() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const manage = can("stalls.manage");
  const list = useServerList<StallRow, CountsSummary>(listFetcher("/stalls"), {
    defaultSort: "open",
    defaultDir: "desc",
    filterKeys: ["status", "school_id"],
    tabKeys: ["status"],
  });
  useOpenRedirect((id) => `/schools/stalls/${id}`); // ?open=ID — the Approvals inbox links a stall close here
  const counts = list.summary?.counts ?? {};

  const columns: Column<StallRow>[] = [
    {
      key: "no",
      label: "Stall",
      sortKey: "no",
      render: (r) => (
        <div data-list-cell="">
          <p>
            <strong>{r.event_no}</strong>
            <small>{r.notes || r.location_code}</small>
          </p>
        </div>
      ),
    },
    { key: "school", label: "School", sortKey: "school", render: (r) => r.school_name },
    {
      key: "location",
      label: "Location",
      sortKey: "location",
      render: (r) => (
        <span>
          {r.location_name}
          <span className="block font-mono text-xs text-muted-foreground">{r.location_code}</span>
        </span>
      ),
    },
    {
      key: "open",
      label: "Opens",
      sortKey: "open",
      render: (r) => <span className="whitespace-nowrap">{formatDate(r.open_date)}</span>,
    },
    {
      key: "close",
      label: "Closes",
      sortKey: "close",
      render: (r) => (r.close_date ? <span className="whitespace-nowrap">{formatDate(r.close_date)}</span> : "No date set"),
    },
    {
      key: "stock", minor: true,
      label: "Sizes on hand",
      align: "right",
      render: (r) => (r.stock_lines ? r.stock_lines : "—"),
    },
    {
      key: "sales",
      label: "Counter sales",
      align: "right",
      render: (r) =>
        r.bills ? (
          <span>
            <strong>{inr(r.sales_net, 0)}</strong>
            <span className="block text-xs text-muted-foreground">{r.bills} bill{r.bills === 1 ? "" : "s"}</span>
          </span>
        ) : (
          "—"
        ),
    },
    { key: "status", label: "Status", sortKey: "status", render: (r) => <StallBadge status={r.status} /> },
  ];

  return (
    <Screen
      code="SC-03"
      title="Stalls & Live Counters"
      description="Open a stall at a school, see what was sent, sold and returned in each size, and close it with a return to the warehouse."
      actions={
        <>
          <Button variant="outline" onClick={() => navigate("/stall-app")}>
            <Smartphone className="h-4 w-4" /> Stall phone app
          </Button>
          {manage && (
            <Button
              onClick={() =>
                navigate("/schools/stalls/new", {
                  state: { school_id: list.filters.school_id ? Number(list.filters.school_id) : null },
                })
              }
            >
              <Plus className="h-4 w-4" /> New stall
            </Button>
          )}
        </>
      }
    >
      <div>
        <ListTabs
          ariaLabel="Stall status"
          value={list.filters.status ?? ""}
          onValueChange={(v) => list.setFilter("status", v)}
          tabs={TABS.map(([v, l, k]) => ({ value: v, label: l, count: counts[k] }))}
        />
        <ListShell
          list={list}
          columns={columns}
          searchPlaceholder="Stall number, school or location…"
          rowHref={(r) => `/schools/stalls/${r.id}`}
          rowLabel={(r) => r.event_no}
          itemLabel="stalls"
          mainFilter={
            <SchoolSelect
              aria-label="School"
              value={list.filters.school_id ? Number(list.filters.school_id) : null}
              onChange={(v) => list.setFilter("school_id", v ? String(v) : "")}
              placeholder="All schools"
              create={false}
            />
          }
          rowActions={(r) => (
            <>
              <DropdownMenuItem onSelect={() => navigate(`/schools/stalls/${r.id}`)}><Eye className="h-4 w-4" /> Open</DropdownMenuItem>
              {manage && r.status === "planned" && <DropdownMenuItem onSelect={() => navigate(`/schools/stalls/${r.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>}
              <DropdownMenuItem onSelect={() => navigate(`/stall-app?location_id=${r.location_id}`)}><Smartphone className="h-4 w-4" /> Open in Stall app</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => navigate(`/schools?school=${r.school_id}`)}><School className="h-4 w-4" /> School 360</DropdownMenuItem>
            </>
          )}
        />
      </div>

      <Checks
        items={[
          "Sent, sold, cut and returned come from the stock of the stall. Metres and pieces are counted apart.",
          "Closing the stall counts what is physically left and dispatches a return transfer to the warehouse at once.",
          "A count that differs from the book requires a reason and a second person's approval before closing.",
        ]}
      />

    </Screen>
  );
}

export interface StallFormState {
  id?: number;
  event_no?: string;
  version?: number;
  updated_at?: string;
  location_version?: number;
  location_created?: boolean;
  mode: "new" | "existing";
  school_id: number | null;
  open_date: string;
  close_date: string;
  location_id: number | null;
  stall_name: string;
  address: string;
  notes: string;
}

// eslint-disable-next-line react-refresh/only-export-components
export function newStallForm(defaultSchoolId: number | null = null): StallFormState {
  const openDate = todayIso();
  return {
    mode: "new",
    school_id: defaultSchoolId,
    open_date: openDate,
    close_date: addDaysIso(openDate, 3) ?? "",
    location_id: null,
    stall_name: "",
    address: "",
    notes: "",
  };
}

export function NewStallForm({
  form,
  setForm,
  onDone,
}: {
  form: StallFormState;
  setForm: (f: StallFormState | null) => void;
  onDone: (id: number) => void;
}) {
  const { refresh: refreshRef } = useReference();
  const set = <K extends keyof StallFormState>(k: K, v: StallFormState[K]) => setForm({ ...form, [k]: v });

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && setForm(null)}
      title={form.id ? `Edit ${form.event_no}` : "New school stall"}
      size="lg"
      submitLabel={form.id ? "Save changes" : "Create stall"}
      description="Creates a stall event for the school. You can let the system create a dedicated stall location (POS & stock enabled under the warehouse) or pick an existing one."
      onSubmit={async ({ idempotencyKey }) => {
        const body = {
            school_id: form.school_id,
            open_date: form.open_date,
            close_date: form.close_date || null,
            location_id: form.mode === "existing" ? form.location_id : null,
            stall_name: form.mode === "new" && form.stall_name ? form.stall_name : null,
            address: form.mode === "new" && form.address ? form.address : null,
            notes: form.notes || null,
            updated_at: form.updated_at, version: form.version, location_version: form.location_version,
          };
        const r = form.id ? await api.put<{ id: number }>(`/stalls/${form.id}`, body, { idempotencyKey }) : await api.post<{ id: number }>("/stalls", body, { idempotencyKey });
        void refreshRef();
        onDone(r.data.id);
        return r;
      }}
    >
      <FieldGroup title="School and dates" icon={School} cols={2}>
        <Field label="School" required className="sm:col-span-2">
          <SchoolSelect value={form.school_id} onChange={(v) => setForm({ ...form, school_id: v, location_id: null })} placeholder="Choose school…" />
        </Field>
        <Field label="Open date" required hint={form.id ? "The stall remains planned until Open stall now is used" : "Today or earlier opens it immediately"}>
          <DateInput value={form.open_date} onChange={(v) => set("open_date", v)} presets={["today", "tomorrow", "+7"]} />
        </Field>
        <Field label="Planned close date">
          <DateInput value={form.close_date} onChange={(v) => set("close_date", v)} presets={["+7", "+15", "+30"]} />
        </Field>
      </FieldGroup>

      <FieldGroup title="Stall location" icon={Store} cols={2}>
        <Field label="Location setup" className="sm:col-span-2">
          <SegmentedControl
            value={form.mode}
            onChange={(m) => set("mode", m)}
            options={[
              { value: "new", label: form.id ? "Edit this stall's location" : "Create a new stall location", icon: Plus, disabled: !!form.id && !form.location_created },
              { value: "existing", label: "Pick an existing stall location", icon: Store },
            ]}
          />
        </Field>
        {form.mode === "new" ? (
          <>
            <Field label="Stall name" hint="Left blank: '<School name> stall'">
              <Input value={form.stall_name} onChange={(e) => set("stall_name", e.target.value)} placeholder="School auditorium counter" />
            </Field>
            <Field label="Address / campus">
              <Textarea rows={2} value={form.address} onChange={(e) => set("address", e.target.value)} placeholder="School campus, Karur" />
            </Field>
          </>
        ) : (
          <Field label="Stall location" required className="sm:col-span-2">
            <LocationSelect value={form.location_id} schoolId={form.school_id} onChange={(v) => set("location_id", v)} types={["stall"]} />
          </Field>
        )}
      </FieldGroup>

      <FieldGroup title="More details" collapsible summary={form.notes ? "Notes" : undefined}>
        <Field label="Notes" className="sm:col-span-2">
          <Textarea rows={2} value={form.notes} onChange={(e) => set("notes", e.target.value)} placeholder="3 rolls + uniform sizes" />
        </Field>
      </FieldGroup>
    </FormDialog>
  );
}

/** Who is limited to this stall: the people with a login at the stall (the person saving keeps their own access). */
/** Pieces kept only for trying on: they stay in the stall's stock, but no bill, order or transfer can take them. */
function TrialPieces({ locationId, canEdit }: { locationId: number; canEdit: boolean }) {
  const [nonce, setNonce] = useState(0);
  const { data } = useFetch<{ variant_id: number; label: string; qty: number }[]>(`/trial-stock?location_id=${locationId}&n=${nonce}`);
  const [pick, setPick] = useState<number | null>(null);
  const [count, setCount] = useState("3");
  const save = async (variantId: number, n: number) => {
    try {
      await api.put("/trial-stock", { location_id: locationId, variant_id: variantId, qty: n });
      setNonce((x) => x + 1);
      setPick(null);
    } catch (e) { toast.error(errorMessage(e)); }
  };
  return (
    <DrawerSection title="Trial pieces (not for sale)">
      <MiniTable rows={data ?? []} empty="No trial pieces: every piece here can be sold." columns={[
        { label: "Item / size", render: (r) => r.label },
        { label: "Kept for trials", align: "right", render: (r) => qty(r.qty) },
        { label: "", align: "right", render: (r) => canEdit && <Button size="sm" variant="outline" onClick={() => save(r.variant_id, 0)}>Sell them again</Button> },
      ]} />
      {canEdit && (
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <div className="min-w-56 flex-1"><VariantPicker value={pick} locationId={locationId} onChange={(v) => setPick(v?.id ?? null)} /></div>
          <NumberStepper min={1} value={count} onChange={setCount} />
          <Button size="sm" disabled={!pick || Number(count) <= 0} onClick={() => pick && save(pick, Number(count))}>Keep for trials</Button>
        </div>
      )}
    </DrawerSection>
  );
}

function StallStaffDialog({ stallId, current, onClose, onDone }: { stallId: number; current: number[]; onClose: () => void; onDone: () => void }) {
  const { data: people, loading, error } = useFetch<{ user_id: number; name: string }[]>(`/stalls/${stallId}/staff-options`);
  const [chosen, setChosen] = useState<number[]>(current);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Who works at this stall" size="sm" submitLabel="Save staff" disabled={!people}
      description="Choose the people who sell at this stall. People limited to places see only the stalls they are chosen for."
      onSubmit={async ({ idempotencyKey }) => { const r = await api.post(`/stalls/${stallId}/staff`, { user_ids: (people ?? []).filter((p) => chosen.includes(p.user_id)).map((p) => p.user_id) }, { idempotencyKey }); onDone(); return r; }}>
      <div className="max-h-72 space-y-1 overflow-auto">
        {(loading || error || people?.length === 0) && <p className="text-sm text-muted-foreground">{loading ? "Loading sellers…" : error || "No sellers need location access."}</p>}
        {people?.map((p) => (
          <label key={p.user_id} className="flex items-center gap-2 text-sm">
            <Checkbox checked={chosen.includes(p.user_id)} onCheckedChange={(checked) => setChosen((c) => checked ? [...c, p.user_id] : c.filter((id) => id !== p.user_id))} />
            {p.name}
          </label>
        ))}
      </div>
    </FormDialog>
  );
}

type StallTodo = "send" | "open" | "prepare" | "close" | "approve" | "wait" | "done";

export function StallDrawer({
  id,
  onClose,
  onChanged,
}: {
  id: number | null;
  onClose: () => void;
  onChanged?: () => void;
}) {
  const { can } = useAuth();
  const { stockLocations, refresh: refreshRef } = useReference();
  const navigate = useNavigate();
  const warehouse = stockLocations.find((l) => l.type === "warehouse")?.id;
  const { data: d, loading, error, reload } = useRecord<StallDetail>("/stalls", id);
  const [closeOpen, setCloseOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [staffOpen, setStaffOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const refresh = () => {
    void reload();
    void refreshRef();
    onChanged?.();
  };

  const openStallNow = async () => {
    if (!d) return;
    setBusy(true);
    try {
      const r = await api.post(`/stalls/${d.event.id}/open`, {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(r.message ?? "Stall opened");
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const approveClose = async () => {
    if (!d?.approval) return;
    if (!(await confirmAction({ title: `Approve closing ${d.event.event_no}?`, body: "The stall will close and its counted unsold stock will be dispatched back.", confirmLabel: "Approve close" }))) return;
    setBusy(true);
    try {
      const r = await api.post(`/approvals/${d.approval.id}/approve`, {});
      toast.success(r.message ?? "Stall close approved and return transfer dispatched");
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const e = d?.event;
  const stallListPath = "/schools/stalls";
  const manageStall = can("stalls.manage");
  const goSendStock = () => e && navigate("/inventory/transfers/new", { state: { from: warehouse, to: e.location_id } });
  const totals = d?.reconciliation.totals ?? [];
  const canSend = !!e && ["open", "planned"].includes(e.status) && can("stock.transfer");
  const nothingSent = !d?.reconciliation.rows.length && !d?.transfers.some((t) => t.direction === "in");
  /** The one thing to do now. Its button stands in the next step only. */
  const todo: StallTodo | null = !d || !e ? null
    : e.status === "closed" ? "done"
      : d.approval?.status === "pending_approval" ? (d.approval.can_decide ? "approve" : "wait")
        : d.can_close && d.preparation_pending ? "prepare"
          : canSend && nothingSent ? "send"
            : e.status === "planned" ? (manageStall ? "open" : null)
              : d.can_close ? "close" : null;
  // A close can wait only because pieces are damaged: then the count does match the book.
  const closeReason = d?.approval?.payload?.damaged?.length && !d.approval.payload.diffs?.length ? "Some pieces are damaged" : "The count differs from the book";
  const steps: Record<StallTodo, NextStep> = {
    send: { title: "Send stock to the stall", detail: "Nothing has been sent here yet.", action: "send" },
    open: { title: "Open the stall", detail: `Selling can start once it is open. Planned for ${formatDate(e?.open_date)}.`, action: "open" },
    prepare: { title: "Prepare the stock first", detail: "Finish labelling or write off the stock in To prepare before closing this stall.", action: "prepare" },
    close: { title: "Close it when selling is over", detail: "Count what is left: it goes back to the warehouse.", action: "close" },
    approve: { title: "Decide the close request", detail: `${closeReason}. Approve it, or ask for a new count.`, action: "approve" },
    wait: { title: "Waiting for approval to close", detail: `${closeReason}, so a second person checks it.`, action: null },
    done: { title: "Stall closed", detail: d?.return_transfer ? `Unsold stock went back on ${d.return_transfer.transfer_no}.` : "No return transfer was made.", action: null, done: true },
  };
  const nextButton: ReactNode = todo === "send" ? <Button onClick={goSendStock}><Truck className="h-4 w-4" /> Send stock to stall</Button>
    : todo === "open" ? <Button onClick={openStallNow} disabled={busy}><Play className="h-4 w-4" /> Open stall now</Button>
      : todo === "prepare" ? <Button asChild><Link to={`/inventory/stock?tab=prepare&location_id=${e?.location_id}`}>Open stock to prepare</Link></Button>
        : todo === "close" ? <Button onClick={() => setCloseOpen(true)}><Lock className="h-4 w-4" /> Close stall & return stock</Button>
          : todo === "approve" ? <>
            <Button onClick={approveClose} disabled={busy}><Check className="h-4 w-4" /> Approve close & return stock</Button>
            <Button variant="outline" onClick={() => setRejectOpen(true)} disabled={busy}><X className="h-4 w-4" /> Reject (recount)</Button>
          </> : undefined;
  const perUnit = (pick: (t: ReconTotal) => number) => totals.length ? totals.map((t) => qty(pick(t), t.uom)).join(" · ") : "0";
  const onTheWay = totals.filter((t) => t.in_transit).map((t) => qty(t.in_transit, t.uom)).join(" · ");
  const sold = d?.sales.totals;

  return (
    <RecordDrawer
      open={id !== null}
      onOpenChange={(o) => !o && onClose()}
      loading={loading}
      error={error}
      wide
      icon={Tent}
      eyebrow={e ? "School stall" : undefined}
      title={e?.event_no ?? "Stall"}
      badge={
        e && (
          <>
            <StallBadge status={e.status} />
            {d?.reconciliation.ledger_ok ? (
              <StatusBadge value="passed" label="Stock matches" />
            ) : (
              <StatusBadge value="failed" label="Stock differs" />
            )}
          </>
        )
      }
      subtitle={e?.school_name}
      facts={e ? [
        { icon: School, label: "School", value: e.school_code || e.school_name, href: `/schools?school=${e.school_id}` },
        { icon: MapPin, label: "Location", value: `${e.location_name} (${e.location_code})` },
        { icon: CalendarDays, label: "Opens", value: formatDate(e.open_date) },
        { icon: CalendarX2, label: "Closes", value: e.close_date ? formatDate(e.close_date) : "No date set" },
      ] : undefined}
      figures={d && sold ? [
        { label: "Sent in", value: perUnit((t) => t.sent_in), sub: onTheWay ? `${onTheWay} on the way` : "nothing on the way", icon: Truck },
        { label: "Sold", value: perUnit((t) => t.sold), sub: `${sold.bills ?? 0} bill${sold.bills === 1 ? "" : "s"}`, icon: ShoppingBag },
        { label: "On hand", value: perUnit((t) => t.on_hand), sub: "at the stall now", icon: Boxes },
        { label: "Counter sales", value: inr(sold.net_after_returns ?? 0, 0), sub: "after returns", icon: IndianRupee },
      ] : undefined}
      next={todo ? <NextStepBanner step={steps[todo]} action={nextButton} /> : undefined}
      side={d && e ? <>
        <Panel title="Details">
          <Facts cols={2} items={[
            ["Opened by", e.opened_by_name],
            ["Closed by", e.closed_by_name ? `${e.closed_by_name} (${formatDateTime(e.closed_at)})` : null],
            ["Return transfer", d.return_transfer ? <Link key="rt" to={`/inventory/transfers?q=${d.return_transfer.transfer_no}`} className="font-medium text-primary hover:underline">{d.return_transfer.transfer_no} ({d.return_transfer.status})</Link> : null],
          ]} />
        </Panel>
        <Panel title="Who works here" action={manageStall && e.status !== "closed" ? <Button size="sm" variant="outline" onClick={() => setStaffOpen(true)}><Pencil className="h-3.5 w-3.5" /> Choose staff</Button> : undefined}>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {(d.staff ?? []).length ? (d.staff ?? []).map((u) => <span key={u.user_id} className="rounded-full border px-2.5 py-0.5 text-xs">{u.name}</span>) : <span className="text-muted-foreground">Nobody is limited to this stall — people with access to every place can still sell here.</span>}
          </div>
        </Panel>
        {(e.notes || e.close_note) && <Panel title="Notes">
          {e.notes && <p className="whitespace-pre-wrap text-sm">{e.notes}</p>}
          {e.close_note && <p className="whitespace-pre-wrap text-sm"><span className="text-muted-foreground">On closing: </span>{e.close_note}</p>}
        </Panel>}
      </> : undefined}
      actions={
        e && (
          <>
            {can("stalls.manage") && (e.status === "planned" ? <Button size="sm" variant="outline" asChild><Link to={`${stallListPath}/${e.id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link></Button> : <Button size="sm" variant="outline" disabled title="Only a planned stall is edited. Correct live stock and cash using their original documents."><Pencil className="h-4 w-4" /> Edit</Button>)}
            {e.status === "planned" && manageStall && todo !== "open" && (
              <Button size="sm" variant="outline" onClick={openStallNow} disabled={busy}>
                <Play className="h-4 w-4" /> Open stall now
              </Button>
            )}
            {canSend && todo !== "send" && <Button size="sm" variant="outline" onClick={goSendStock}><Truck className="h-4 w-4" /> Send stock to stall</Button>}
            <Button size="sm" variant="outline" onClick={() => navigate(`/stall-app?location_id=${e.location_id}`)}>
              <Smartphone className="h-4 w-4" /> Open in Stall app
            </Button>
            <Button size="sm" variant="outline" onClick={() => openPrintPreview(`/print/stalls/${e.id}/settlement`, `Settlement · ${e.event_no}`)}>
              <Printer className="h-4 w-4" /> Settlement sheet
            </Button>
            <Button size="sm" variant="outline" onClick={() => void downloadStallSettlementCsv(e.id, e.event_no).catch((err) => toast.error(errorMessage(err)))}>
              <Download className="h-4 w-4" /> Settlement CSV
            </Button>
            {d?.can_close && d.preparation_pending && todo !== "prepare" && (
              <Button size="sm" variant="outline" asChild>
                <Link to={`/inventory/stock?tab=prepare&location_id=${e.location_id}`}>Open stock to prepare</Link>
              </Button>
            )}
            {d?.can_close && !d.preparation_pending && todo !== "close" && (
              <Button size="sm" variant="outline" onClick={() => setCloseOpen(true)}>
                <Lock className="h-4 w-4" /> Close stall & return stock
              </Button>
            )}
          </>
        )
      }
    >
      {d && e && (
        <>
          {d.can_close && d.preparation_pending && todo !== "prepare" && (
            <p className="mb-3 text-sm text-muted-foreground">Finish labelling or write off the stock in To prepare before closing this stall.</p>
          )}
          <Pipeline title="Stall progress" label="Stall steps" steps={stallSteps(d)} />

          {d.approval && (
            <div
              className={`space-y-2 rounded-lg border p-4 text-sm ${
                d.approval.status === "pending_approval" ? "border-warning/30 bg-warning/10" : "bg-muted/30"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-warning" />
                  <strong>Close approval {d.approval.request_no}</strong>
                  <StatusBadge value={d.approval.status} />
                </div>
                {d.approval.can_decide && todo !== "approve" && (
                  <div className="flex gap-2">
                    <Button size="sm" onClick={approveClose} disabled={busy}>
                      <Check className="h-4 w-4" /> Approve close & return stock
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setRejectOpen(true)} disabled={busy}>
                      <X className="h-4 w-4" /> Reject (recount)
                    </Button>
                  </div>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                Requested by {d.approval.requested_by_name} on {formatDateTime(d.approval.created_at)} · {d.approval.reason}
              </p>
              {d.approval.payload?.damaged && d.approval.payload.damaged.length > 0 && (
                <MiniTable
                  rows={d.approval.payload.damaged}
                  columns={[
                    { label: "Damaged item / size", render: (x) => x.label },
                    { label: "Book qty", align: "right", render: (x) => qty(x.book_qty, x.uom) },
                    { label: "Damaged qty", align: "right", render: (x) => <strong className="text-warning">{qty(x.damaged_qty, x.uom)}</strong> },
                  ]}
                />
              )}
              {d.approval.payload?.diffs && d.approval.payload.diffs.length > 0 && (
                <MiniTable
                  rows={d.approval.payload.diffs}
                  columns={[
                    { label: "Size / item", render: (x) => x.label },
                    { label: "Book qty", align: "right", render: (x) => qty(x.book_qty, x.uom) },
                    { label: "Counted qty", align: "right", render: (x) => qty(x.counted_qty, x.uom) },
                    {
                      label: "Difference",
                      align: "right",
                      render: (x) => (
                        <strong className={x.diff_qty < 0 ? "text-destructive" : "text-success"}>
                          {x.diff_qty > 0 ? "+" : ""}
                          {qty(x.diff_qty, x.uom)}
                        </strong>
                      ),
                    },
                  ]}
                />
              )}
            </div>
          )}

          <DrawerSection
            title="Stock at the stall"
            action={<span className="text-xs text-muted-foreground">{formatDateTime(d.window.from)} to {formatDateTime(d.window.to)}</span>}
          >
            {totals.filter((t) => t.opening || t.cut_out || t.cut_in || t.returned || t.other).map((t) => (
              <p key={t.uom} className="text-xs text-muted-foreground">
                <strong className="text-foreground">{UOM_LONG[t.uom] ?? t.uom}</strong>
                {t.opening ? ` · Opening ${qty(t.opening, t.uom)}` : ""}
                {t.cut_out ? ` · Cut −${qty(t.cut_out, t.uom)}` : ""}
                {t.cut_in ? ` · Cut +${qty(t.cut_in, t.uom)}` : ""}
                {t.returned ? ` · Returned ${qty(t.returned, t.uom)}` : ""}
                {t.other ? ` · Adjusted ${t.other > 0 ? "+" : ""}${qty(t.other, t.uom)}` : ""}
              </p>
            ))}

            <MiniTable
              rows={d.reconciliation.rows}
              empty="No stock movements at this stall yet — send rolls and uniforms from the warehouse."
              columns={[
                {
                  label: "Item / size",
                  render: (r) => (
                    <span>
                      <strong>{r.label}</strong>
                      <span className="block font-mono text-xs text-muted-foreground">
                        {r.variant_sku} · {UOM_LONG[r.uom] ?? r.uom}
                      </span>
                    </span>
                  ),
                },
                { label: "Opening", align: "right", render: (r) => (r.opening ? qty(r.opening, r.uom) : "—") },
                { label: "Sent in", align: "right", render: (r) => (r.sent_in ? qty(r.sent_in, r.uom) : "—") },
                { label: "Sold", align: "right", render: (r) => (r.sold ? qty(r.sold, r.uom) : "—") },
                {
                  label: "Cut at stall",
                  align: "right",
                  render: (r) =>
                    r.cut_out ? (
                      <span className="text-warning">−{qty(r.cut_out, r.uom)}</span>
                    ) : r.cut_in ? (
                      <span className="text-success">+{qty(r.cut_in, r.uom)}</span>
                    ) : (
                      "—"
                    ),
                },
                { label: "Returned", align: "right", render: (r) => (r.returned ? qty(r.returned, r.uom) : "—") },
                {
                  label: "Adjusted",
                  align: "right",
                  render: (r) =>
                    r.other ? (
                      <span className={r.other < 0 ? "text-destructive" : "text-success"}>
                        {r.other > 0 ? "+" : ""}
                        {qty(r.other, r.uom)}
                      </span>
                    ) : (
                      "—"
                    ),
                },
                {
                  label: "On hand",
                  align: "right",
                  render: (r) => (
                    <strong>
                      {qty(r.on_hand, r.uom)}
                      {r.in_transit ? <span className="block text-xs font-normal text-warning">+{qty(r.in_transit, r.uom)} transit</span> : null}
                    </strong>
                  ),
                },
              ]}
            />
          </DrawerSection>

          <DrawerSection
            title="Counter sales by day"
            action={
              d.sales.totals.bills > 0 && (
                <span className="text-xs text-muted-foreground">
                  {TENDER_LABELS.filter(([k]) => d.sales.totals[k] > 0).map(([k, label]) => `${label} ${inr(d.sales.totals[k], 0)}`).join(" · ") || "no money taken"}
                  {d.sales.totals.returns > 0 ? ` · Returns −${inr(d.sales.totals.returns, 0)}` : ""}
                </span>
              )
            }
          >
            <MiniTable
              rows={d.sales.days}
              empty="No bills at this stall yet"
              columns={[
                { label: "Date", render: (s) => formatDate(s.day) },
                { label: "Bills", align: "right", render: (s) => s.bills },
                ...TENDER_LABELS.map(([k, label]) => ({ label, align: "right" as const, render: (s: SalesDay) => (s[k] ? inr(s[k], 0) : "—") })),
                { label: "Bill total", align: "right", render: (s) => inr(s.net, 0) },
                { label: "Returns", align: "right", render: (s) => (s.returns ? `−${inr(s.returns, 0)}` : "—") },
                { label: "Net after returns", align: "right", render: (s) => <strong>{inr(s.net_after_returns, 0)}</strong> },
              ]}
            />
            {Math.abs(d.sales.totals.tender_diff) > 0.005 && (
              <p className="mt-1 text-xs text-warning">The money taken differs from the bill totals by {inr(d.sales.totals.tender_diff, 2)} — check the day's bills.</p>
            )}
          </DrawerSection>

          {d.event.status !== "closed" && <TrialPieces locationId={d.event.location_id} canEdit={can("stalls.manage")} />}

          <DrawerSection title="Transfers to and from this stall">
            <MiniTable
              rows={d.transfers}
              empty="No transfers yet"
              columns={[
                {
                  label: "Transfer",
                  render: (t) => (
                    <Link to={`/inventory/transfers?q=${t.transfer_no}`} className="whitespace-nowrap font-medium text-primary hover:underline">
                      {t.transfer_no}
                    </Link>
                  ),
                },
                {
                  label: "Direction",
                  render: (t) => (
                    <StatusBadge
                      value={t.direction === "in" ? "in_stock" : "returned"}
                      label={t.direction === "in" ? "Sent to stall" : "Return to warehouse"}
                    />
                  ),
                },
                { label: "Route", render: (t) => `${t.from_name} → ${t.to_name}` },
                { label: "Items", render: (t) => <span className="text-xs">{t.items ?? `${t.line_count} lines`}</span> },
                { label: "Status", render: (t) => <StatusBadge value={t.status} /> },
              ]}
            />
          </DrawerSection>
        </>
      )}

      {d && staffOpen && <StallStaffDialog stallId={d.event.id} current={(d.staff ?? []).map((u) => u.user_id)} onClose={() => setStaffOpen(false)} onDone={refresh} />}
      {d && closeOpen && (
        <CloseStallDialog
          detail={d}
          onClose={() => setCloseOpen(false)}
          onDone={() => {
            setCloseOpen(false);
            refresh();
          }}
        />
      )}

      {d?.approval && rejectOpen && (
        <ReasonDialog
          title={`Reject close request ${d.approval.request_no}`}
          submit="Reject — ask for recount"
          label="Note for stall manager"
          onClose={() => setRejectOpen(false)}
          onSubmit={async (note) => {
            const r = await api.post(`/approvals/${d.approval!.id}/reject`, { note });
            setRejectOpen(false);
            refresh();
            return r;
          }}
        />
      )}
    </RecordDrawer>
  );
}

function stallSteps(d: StallDetail): Step[] {
  const { event: e, approval } = d;
  const at = { planned: 0, open: 1, closing: 2, closed: 3 }[e.status] ?? 0;
  const state = (i: number): Step["state"] => (i < at || at === 3 ? "done" : i === at ? "current" : "todo");
  return [
    { key: "planned", title: "Planned", state: state(0) },
    { key: "open", title: "Open", state: state(1) },
    // Only a count that differs from the book waits for an approval.
    { key: "closing", title: "Count checked", state: at === 3 && !approval ? "skipped" : state(2) },
    { key: "closed", title: "Closed", state: state(3) },
  ];
}

export function CloseStallDialog({
  detail,
  onClose,
  onDone,
}: {
  detail: StallDetail;
  onClose: () => void;
  onDone: () => void;
}) {
  const { user, role } = useAuth();
  const isOwner = ownerSelfApproves(role ?? user?.role);
  const bookRows = detail.reconciliation.rows.filter((r) => Math.abs(r.on_hand) > 0.0005);
  // Goods found at the stall that the book does not have (book 0): counted here, they come back as a difference that needs the second person.
  const [found, setFound] = useState<{ variant_id: number; label: string; variant_sku: string; uom: string; on_hand: number }[]>([]);
  const stockRows = [...bookRows, ...found];
  const [counts, setCounts] = useState<Record<number, string>>(() =>
    Object.fromEntries(bookRows.map((r) => [r.variant_id, String(r.on_hand)])),
  );
  const [damaged, setDamaged] = useState<Record<number, string>>(() =>
    Object.fromEntries(bookRows.map((r) => [r.variant_id, "0"])),
  );
  const [note, setNote] = useState("");

  const overBook = stockRows.filter((r) => Number(damaged[r.variant_id] ?? 0) > r.on_hand + 0.0005);
  const totalDamaged = Math.round(stockRows.reduce((s, r) => s + (Number(damaged[r.variant_id] ?? 0) || 0), 0) * 1000) / 1000;
  const damageLimit = detail.damage_approval_limit ?? 0;
  const damageNeedsApproval = totalDamaged > damageLimit + 0.0005;
  const diffs = stockRows.filter((r) => Math.abs((Number(counts[r.variant_id] ?? 0) + Number(damaged[r.variant_id] ?? 0)) - r.on_hand) > 0.0005);
  const hasDiff = diffs.length > 0;
  const needsApproval = hasDiff || damageNeedsApproval;

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Close ${detail.event.event_no} & return unsold stock`} confirmSubmit={{ title: (`Close ${detail.event.event_no} & return unsold stock`) + "?", body: "This closes the stall and dispatches the counted unsold stock back to the warehouse, or requests approval for a difference or damaged pieces above the limit.", confirmLabel: needsApproval ? "Request close approval" : "Close stall & dispatch return" }}
      size="lg"
      disabled={overBook.length > 0}
      submitLabel={needsApproval ? "Request close approval" : "Close stall & dispatch return"}
      description="Count every roll and uniform size physically remaining at the stall. Good pieces return to the warehouse; damaged pieces are recorded against what is left after sales and returns."
      onSubmit={async ({ idempotencyKey }) => {
        const lines = stockRows.map((r) => ({
          variant_id: r.variant_id,
          counted_qty: Number(counts[r.variant_id] ?? 0),
          damaged_qty: Number(damaged[r.variant_id] ?? 0),
        }));
        const send = (move: boolean) => api.post(`/stalls/${detail.event.id}/close`, { lines, note: note || null, ...(move ? { move_orders: true } : {}) }, { idempotencyKey: move ? `${idempotencyKey}-m` : idempotencyKey });
        const r = await send(false).catch(async (e: unknown) => {
          if ((e as { code?: string }).code !== "stall_orders_waiting") throw e;
          if (!(await confirmAction({ title: "Pieces are kept here for customers", body: errorMessage(e), confirmLabel: "Move the orders and close" }))) throw e;
          return send(true);
        });
        onDone();
        return r;
      }}
    >
      {stockRows.length === 0 ? (
        <p className="flex items-center gap-2 rounded-lg border bg-success/10 px-3 py-2.5 text-sm text-success">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          Nothing is left on hand at this stall — closing will finish the event immediately.
        </p>
      ) : (
        <MiniTable
          rows={stockRows}
          columns={[
            {
              label: "Item / size",
              render: (r) => (
                <span>
                  <strong>{r.label}</strong>
                  <span className="block font-mono text-xs text-muted-foreground">{r.variant_sku}</span>
                </span>
              ),
            },
            { label: "Book on hand", align: "right", render: (r) => qty(r.on_hand, r.uom) },
            {
              label: "Counted (good)",
              width: "w-36 min-w-[9rem]",
              align: "right",
              render: (r) => (
                <NumberStepper
                  aria-label={`Counted (good) for ${r.label}`}
                  value={counts[r.variant_id] ?? "0"}
                  uom={r.uom}
                  min={0}
                  onChange={(v) => setCounts({ ...counts, [r.variant_id]: v })}
                />
              ),
            },
            {
              label: "Damaged",
              width: "w-36 min-w-[9rem]",
              align: "right",
              render: (r) => (
                <NumberStepper
                  aria-label={`Damaged for ${r.label}`}
                  value={damaged[r.variant_id] ?? "0"}
                  uom={r.uom}
                  min={0}
                  max={Math.max(0, r.on_hand)}
                  onChange={(v) => {
                    // A piece moved to Damaged is no longer a good one: keep the two adding up to the book when they did before.
                    const was = Number(counts[r.variant_id] ?? 0) + Number(damaged[r.variant_id] ?? 0);
                    if (Math.abs(was - r.on_hand) <= 0.0005) setCounts({ ...counts, [r.variant_id]: String(Math.max(0, Math.round((r.on_hand - Number(v || 0)) * 1000) / 1000)) });
                    setDamaged({ ...damaged, [r.variant_id]: v });
                  }}
                />
              ),
            },
            {
              label: "Difference",
              align: "right",
              render: (r) => {
                const diff = Math.round(((Number(counts[r.variant_id] ?? 0) + Number(damaged[r.variant_id] ?? 0)) - r.on_hand) * 1000) / 1000;
                if (Math.abs(diff) <= 0.0005) return <span className="text-xs text-success">Matches</span>;
                return (
                  <strong className={diff < 0 ? "text-destructive" : "text-warning"}>
                    {diff > 0 ? "+" : ""}
                    {qty(diff, r.uom)}
                  </strong>
                );
              },
            },
          ]}
        />
      )}

      {overBook.length > 0 && (
        <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <strong>Damaged cannot be more than what is left at the stall</strong> ({overBook.map((r) => r.label).join(", ")}).
          </div>
        </div>
      )}

      <Field label="Found at the stall but not on the book?" hint={isOwner ? "Pick the item and size, then count it above. A found piece is posted as a plus difference once approved (as the owner, you can approve it yourself)." : "Pick the item and size, then count it above. A found piece is posted as a plus difference after the second person approves."}>
        <VariantPicker
          value={null}
          onChange={(v) => {
            if (!v || stockRows.some((r) => r.variant_id === v.id)) return;
            setFound([...found, { variant_id: v.id, label: v.label, variant_sku: v.variant_sku, uom: v.uom, on_hand: 0 }]);
            setCounts({ ...counts, [v.id]: "1" });
            setDamaged({ ...damaged, [v.id]: "0" });
          }}
          placeholder="Search item, SKU or barcode…"
          aria-label="Add a found item"
        />
      </Field>

      {damageNeedsApproval && (
        <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 p-3 text-xs text-warning">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <strong>{damageLimit > 0 ? `Damaged pieces (${totalDamaged}) are above the limit of ${damageLimit}.` : "Damaged pieces need approval."}</strong>{" "}
            {isOwner ? "Closing asks for an approval, which you can give yourself as the owner." : "A second person who can manage stalls has to approve this close."}
          </div>
        </div>
      )}

      {hasDiff ? (
        <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 p-3 text-xs text-warning">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <strong>Count differs from the book on {diffs.length} size{diffs.length === 1 ? "" : "s"}.</strong> {isOwner ? "Closing asks for an approval, which you can give yourself as the owner" : "A second person who can manage stalls has to approve this close"}
            ; on approval, the difference is posted as an adjustment and the remaining stock is dispatched back to the warehouse.
          </div>
        </div>
      ) : !damageNeedsApproval && stockRows.length > 0 ? (
        <p className="flex items-center gap-1.5 text-xs text-success">
          <ArrowLeftRight className="h-3.5 w-3.5" />
          All counts match the book — a return transfer to the warehouse will be created and dispatched at once.
        </p>
      ) : null}

      <Field
        label="Close note / reason"
        required={needsApproval}
        hint={needsApproval ? "Required when the count differs from the book or damaged pieces exceed the limit" : "Optional note for the return transfer"}
      >
        <Textarea
          rows={2}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={hasDiff ? "Explain why the count differs from the book…" : "Unsold stock packed and returned to warehouse"}
        />
      </Field>
    </FormDialog>
  );
}
