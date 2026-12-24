import { useMemo, useState, type ReactNode } from "react";
import { generatePath, Link, useNavigate } from "react-router-dom";
import { AlertTriangle, Ban, CalendarClock, CalendarDays, Eye, Factory, GraduationCap, Handshake, IndianRupee, Pencil, Plus, Printer, RefreshCw, ReceiptText, School, ShoppingCart, Tag, UsersRound } from "lucide-react";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { Checks, DrawerSection, Facts, MiniTable, RecordDrawer } from "@/components/erp/RecordDrawer";
import { FigureRow } from "@/components/erp/FigureRow";
import { FormSummary } from "@/components/erp/FormSections";
import { NextStepBanner, type NextStep } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { LineEditor } from "@/components/erp/LineEditor";
import { ItemPicker, PartyPicker, SchoolSelect } from "@/components/erp/Pickers";
import { AttachmentsPanel } from "@/pages/purchase/AttachmentsPanel";
import { ChoiceChips, DateRangeInput, FieldGroup, MoneyInput, NumberStepper } from "@/components/forms";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Field } from "@/components/raymond/Field";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ListExport } from "@/components/raymond/ListExport";
import { EXPORTS } from "@/lib/exportColumns";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch, useRecord } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { openPrintPreview } from "@/lib/printPreview";
import { errorMessage } from "@/lib/api/errors";
import { addDaysIso, formatDate, formatDateTime, inr, parseDate, todayIso, toIsoDate } from "@/lib/format";
import { qty, UOM_LONG } from "@/lib/units";
import type { CountsSummary } from "@/types/common";

interface AgreementRow {
  id: number;
  agreement_no: string;
  school_id: number;
  school_name: string;
  school_code: string;
  party_id: number | null;
  party_name: string | null;
  start_date: string;
  end_date: string;
  status: string;
  state: "active" | "upcoming" | "expired" | "cancelled";
  expected_strength: number;
  buffer_pct: number;
  sets_per_student: number;
  notes: string | null;
  renewed_from_id: number | null;
  rates_applied_at: string | null;
  days_left: number;
  days_to_start: number;
  lines_count: number;
  version: number;
  est_value?: number;
}

interface AgreementLine {
  id: number;
  size?: string;
  item_id: number;
  rate: number;
  est_qty: number | null;
  price_rule_id: number | null;
  sku: string;
  item_name: string;
  uom: string;
  item_type: string;
  base_rate: number;
  rule_rate: number | null;
  rule_active: boolean | null;
  rule_from: string | null;
  rule_to: string | null;
}

export interface AgreementDetail extends AgreementRow {
  terms: string | null;
  renewed_from_no: string | null;
  renewed_to_id: number | null;
  renewed_to_no: string | null;
  cancel_reason: string | null;
  cancelled_by_name: string | null;
  cancelled_at: string | null;
  lines_without_estimate?: number;
  lines: AgreementLine[];
}

interface PlanLine {
  item_id: number;
  item_name: string;
  sku: string;
  uom: string;
  item_type: string;
  rate: number;
  basis: "estimate" | "strength" | "plan";
  expected: number;
  stock: { total: number; warehouse: number; shop: number; stall: number; unit: number; in_transit: number };
  open_jobs: { qty: number; cards: { id: number; wo_no: string; status: string; expected_return_date: string | null; remaining: number }[] };
  shortfall: number;
  covered_pct: number;
  sizes: { variant_id: number; size: string | null; variant_sku: string; stock: number; open_jobs: number; sold_before: number; suggested: number }[];
}

interface PlanData {
  production_plan?: { id: number; plan_no: string; revision: number; season: string } | null;
  agreement_id: number;
  school_id: number;
  school_name: string;
  agreement_no: string;
  expected_strength: number;
  buffer_pct: number;
  sets_per_student: number;
  students_planned: number;
  lines: PlanLine[];
  totals: { uom: string; expected: number; stock: number; open_jobs: number; shortfall: number }[];
}

interface FormLine {
  item_id: number | null;
  item_name?: string;
  uom?: string;
  base_rate?: number;
  size?: string;
  rate: string;
  est_qty: string;
}

const TABS = [
  ["", "All", "all"],
  ["active", "Active", "active"],
  ["upcoming", "Upcoming", "upcoming"],
  ["expired", "Expired", "expired"],
  ["cancelled", "Cancelled", "cancelled"],
] as const;

const DURATION_PRESETS = [
  { value: "3", label: "3 months" },
  { value: "6", label: "6 months" },
  { value: "12", label: "1 year" },
  { value: "24", label: "2 years" },
  { value: "36", label: "3 years" },
  { value: "60", label: "5 years" },
];

/** Mirrors SchoolHubController::addMonths — last day of an N-month period starting on `start` (1 Jun + 3m → 31 Aug). */
function addMonthsIso(start: string, months: number): string | null {
  const s = parseDate(start);
  if (!s) return null;
  let y = s.getFullYear();
  let m = s.getMonth() + 1 + months;
  y += Math.floor((m - 1) / 12);
  m = ((m - 1) % 12) + 1;
  const daysInMonth = new Date(y, m, 0).getDate();
  const d = Math.min(s.getDate(), daysInMonth);
  const end = new Date(y, m - 1, d);
  end.setDate(end.getDate() - 1);
  return toIsoDate(end);
}

/** Mirrors SchoolHubController::periodError — agreements must run between 3 months and 5 years. */
function agreementPeriodError(start: string, end: string): string | null {
  if (!start || !end) return null;
  if (end < start) return "End date is before the start date";
  const minEnd = addMonthsIso(start, 3);
  const maxEnd = addMonthsIso(start, 60);
  if (minEnd && end < minEnd) return `An agreement runs at least 3 months (earliest end is ${formatDate(minEnd)})`;
  if (maxEnd && end > maxEnd) return `An agreement runs at most 5 years (latest end is ${formatDate(maxEnd)})`;
  return null;
}

/** Whole months in a period when it matches an exact month anniversary, else null. */
function monthsBetween(start: string, end: string): number | null {
  for (let m = 3; m <= 60; m++) {
    if (addMonthsIso(start, m) === end) return m;
  }
  return null;
}

const blankLine = (): FormLine => ({ item_id: null, size: "", rate: "", est_qty: "" });

// eslint-disable-next-line react-refresh/only-export-components
export function newAgreementForm(schoolId?: number | null): Record<string, any> {
  const start = todayIso();
  return {
    school_id: schoolId ?? null,
    party_id: null,
    party_name: "",
    start_date: start,
    end_date: addMonthsIso(start, 12) ?? "",
    expected_strength: "2500",
    buffer_pct: "15",
    sets_per_student: "1",
    notes: "",
    terms: "",
    lines: [blankLine()],
  };
}

// eslint-disable-next-line react-refresh/only-export-components
export function agreementToForm(a: AgreementDetail): Record<string, any> {
  return {
    id: a.id,
    agreement_no: a.agreement_no,
    version: a.version,
    school_id: a.school_id,
    party_id: a.party_id,
    party_name: a.party_name ?? "",
    start_date: a.start_date,
    end_date: a.end_date,
    expected_strength: String(a.expected_strength),
    buffer_pct: String(a.buffer_pct),
    sets_per_student: String(a.sets_per_student),
    notes: a.notes ?? "",
    terms: a.terms ?? "",
    lines: a.lines.map((l) => ({
      item_id: l.item_id,
      item_name: l.item_name,
      uom: l.uom,
      base_rate: l.base_rate,
      size: l.size ?? "",
      rate: String(l.rate),
      est_qty: l.est_qty !== null ? String(l.est_qty) : "",
    })),
  };
}

/** SC-02 School Agreements — 3 months to 5 years, agreed rates, student strength + buffer, and pre-season production plan. */
export default function Agreements() {
  const { can } = useAuth();
  const manage = can("schools.manage");
  const navigate = useNavigate();
  const list = useServerList<AgreementRow, CountsSummary>(listFetcher("/school-agreements"), {
    defaultSort: "start",
    defaultDir: "desc",
    filterKeys: ["status", "school_id"],
    tabKeys: ["status"],
  });
  useOpenRedirect((id) => `/schools/agreements/${id}`);
  const counts = list.summary?.counts ?? {};

  const columns: Column<AgreementRow>[] = [
    {
      key: "no",
      label: "Agreement",
      sortKey: "no",
      render: (r) => (
        <div data-list-cell="">
          <p>
            <strong>{r.agreement_no}</strong>
            <small>{r.notes || (r.renewed_from_id ? "Renewed" : `${r.lines_count} item${r.lines_count === 1 ? "" : "s"}`)}</small>
          </p>
        </div>
      ),
    },
    {
      key: "school",
      label: "School",
      sortKey: "school",
      render: (r) => (
        <span>
          {r.school_name}
          <span className="block text-xs text-muted-foreground">
            {r.school_code}
            {r.party_name && r.party_name !== r.school_name ? ` · ${r.party_name}` : ""}
          </span>
        </span>
      ),
    },
    {
      key: "start",
      label: "Period",
      sortKey: "start",
      render: (r) => (
        <span>
          <span className="whitespace-nowrap">{formatDate(r.start_date)}</span> – <span className="whitespace-nowrap">{formatDate(r.end_date)}</span>
          <span className="block text-xs text-muted-foreground">
            {r.state === "active"
              ? `${r.days_left} days left`
              : r.state === "upcoming"
                ? `Starts in ${r.days_to_start} days`
                : r.state === "expired"
                  ? "Ended"
                  : "Cancelled"}
          </span>
        </span>
      ),
    },
    {
      key: "strength", minor: true,
      label: "Strength + buffer",
      sortKey: "strength",
      align: "right",
      render: (r) => {
        const planned = Math.ceil(r.expected_strength * (1 + r.buffer_pct / 100));
        return (
          <span>
            {r.expected_strength.toLocaleString("en-IN")}
            <span className="block text-xs text-muted-foreground">
              +{r.buffer_pct}% → {planned.toLocaleString("en-IN")} · {r.sets_per_student} set
            </span>
          </span>
        );
      },
    },
    { key: "items", minor: true, label: "Items", align: "right", render: (r) => r.lines_count },
    {
      key: "rates",
      label: "Price rules",
      render: (r) =>
        r.rates_applied_at ? (
          <StatusBadge value="active" label="Applied" />
        ) : (
          <span className="text-xs text-muted-foreground">Not applied</span>
        ),
    },
    { key: "state", label: "Status", render: (r) => <StatusBadge value={r.state} /> },
  ];

  return (
    <Screen
      code="SC-02"
      title="School Agreements"
      description="Agreements of 3 months to 5 years — agreed rates, student strength with buffer, and pre-season production planning."
      actions={
        <>
          <ListExport spec={EXPORTS.agreements} list={list} />
          {list.filters.school_id && (
            <Button variant="outline" onClick={() => navigate(`/schools?school=${list.filters.school_id}`)}>
              <Handshake className="h-4 w-4" /> School 360
            </Button>
          )}
          {manage && (
            <Button
              onClick={() =>
                navigate("/schools/agreements/new", {
                  state: { school_id: list.filters.school_id ? Number(list.filters.school_id) : null },
                })
              }
            >
              <Plus className="h-4 w-4" /> New agreement
            </Button>
          )}
        </>
      }
    >
      <div>
        <ListTabs
          ariaLabel="Agreement status"
          value={list.filters.status ?? ""}
          onValueChange={(v) => list.setFilter("status", v)}
          tabs={TABS.map(([v, l, k]) => ({ value: v, label: l, count: counts[k] }))}
        />
        <ListShell
          list={list}
          columns={columns}
          searchPlaceholder="Agreement number, school or notes…"
          rowHref={(r) => `/schools/agreements/${r.id}`}
          rowLabel={(r) => r.agreement_no}
          itemLabel="agreements"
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
              <DropdownMenuItem onSelect={() => navigate(`/schools/agreements/${r.id}`)}><Eye className="h-4 w-4" /> Open</DropdownMenuItem>
              {manage && r.state !== "cancelled" && <DropdownMenuItem onSelect={() => navigate(`/schools/agreements/${r.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</DropdownMenuItem>}
              <DropdownMenuItem onSelect={() => navigate(`/schools?school=${r.school_id}`)}><School className="h-4 w-4" /> School 360</DropdownMenuItem>
            </>
          )}
        />
      </div>

      <Checks
        items={[
          "An agreement runs from 3 months to 5 years; next season's production starts as soon as this season ends.",
          "Expected pieces = strength × (1 + buffer %) × sets per student (or the school's own estimate for an item).",
          "Still needed = expected − stock in all locations − open work cards of this school.",
        ]}
      />
    </Screen>
  );
}

export function AgreementForm({
  form,
  setForm,
  onDone,
}: {
  form: Record<string, any>;
  setForm: (f: Record<string, any> | null) => void;
  onDone: (id: number) => void;
}) {
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  const lines: FormLine[] = form.lines;
  const periodErr = agreementPeriodError(form.start_date, form.end_date);
  const currentPreset = useMemo(() => {
    const m = monthsBetween(form.start_date, form.end_date);
    return m ? String(m) : null;
  }, [form.start_date, form.end_date]);

  const strength = Number(form.expected_strength || 0);
  const buffer = Number(form.buffer_pct || 0);
  const sets = Number(form.sets_per_student || 1);
  const plannedStudents = Math.ceil(strength * (1 + buffer / 100));
  const plannedPieces = Math.ceil(strength * (1 + buffer / 100) * sets);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && setForm(null)}
      title={form.id ? `Edit ${form.agreement_no}` : "New school agreement"}
      size="xl"
      submitLabel={form.id ? "Save changes" : "Save agreement"}
      disabled={!!periodErr}
      summary={<FormSummary rows={[
        { label: "Items", value: lines.filter((l) => l.item_id).length },
        { label: "Students expected", value: strength.toLocaleString("en-IN") },
        { label: `With ${buffer}% buffer`, value: plannedStudents.toLocaleString("en-IN") },
        { label: "Pieces per item", value: plannedPieces.toLocaleString("en-IN"), strong: true },
      ]} />}
      description="Record the school's agreed items and rates for 3 months to 5 years, plus student strength and buffer for pre-season production."
      onSubmit={async ({ idempotencyKey, confirmed }) => {
        const body = {
          school_id: form.school_id,
          party_id: form.party_id || null,
          start_date: form.start_date,
          end_date: form.end_date,
          expected_strength: Number(form.expected_strength || 0),
          buffer_pct: Number(form.buffer_pct || 0),
          sets_per_student: Number(form.sets_per_student || 1),
          notes: form.notes || null,
          terms: form.terms || null,
          confirm_overlap: confirmed,
          version: form.version,
          lines: lines
            .filter((l) => l.item_id)
            .map((l) => ({
              item_id: l.item_id,
              rate: l.rate,
              est_qty: l.est_qty ? Number(l.est_qty) : null,
              size: (l.size ?? "").trim(),
            })),
        };
        const r = form.id
          ? await api.put<{ id: number }>(`/school-agreements/${form.id}`, body)
          : await api.post<{ id: number }>("/school-agreements", body, { idempotencyKey });
        onDone(r.data.id);
        return r;
      }}
    >
      <FieldGroup title="School and period" icon={GraduationCap} hint="Must run between 3 months and 5 years" cols={2}>
        <Field label="School" required className="sm:col-span-2">
          <SchoolSelect
            value={form.school_id}
            onChange={(v) => set("school_id", v)}
            placeholder="Choose school…"
            disabled={!!form.id}
          />
          {form.id && <p className="mt-1 text-xs text-muted-foreground">The school cannot be changed on an agreement — cancel it and make a new one for another school.</p>}
        </Field>
        <div className="sm:col-span-2 space-y-1">
          <DateRangeInput
            from={form.start_date}
            to={form.end_date}
            presets={[]}
            onChange={(nextStart, nextEnd) => {
              const resolvedEnd =
                nextStart !== form.start_date && nextEnd === form.end_date && currentPreset
                  ? addMonthsIso(nextStart, Number(currentPreset)) ?? nextEnd
                  : nextEnd;
              setForm({ ...form, start_date: nextStart, end_date: resolvedEnd });
            }}
          />
          {periodErr && <p className="text-xs text-destructive">{periodErr}</p>}
        </div>
        <Field label="Duration preset" className="sm:col-span-2" hint="Sets the end date from the start date">
          <ChoiceChips
            value={currentPreset}
            onChange={(v) => {
              const end = addMonthsIso(form.start_date, Number(v));
              if (end) set("end_date", end);
            }}
            options={DURATION_PRESETS}
          />
        </Field>
      </FieldGroup>

      <FieldGroup
        title="Student strength and buffer"
        icon={UsersRound}
        hint={`${plannedStudents.toLocaleString("en-IN")} students planned · ${plannedPieces.toLocaleString("en-IN")} pcs per uniform item`}
        cols={3}
      >
        <Field label="Expected strength (students)" hint="What the school says it has">
          <NumberStepper value={form.expected_strength} onChange={(v) => set("expected_strength", v)} step={50} min={0} max={100000} />
        </Field>
        <Field label="Buffer %" hint="Extra admissions (e.g. 15% = 375 on 2,500)">
          <NumberStepper value={form.buffer_pct} onChange={(v) => set("buffer_pct", v)} uom="%" step={5} min={0} max={200} />
        </Field>
        <Field label="Sets per student" hint="Usually 1 or 2 sets per student">
          <NumberStepper value={form.sets_per_student} onChange={(v) => set("sets_per_student", v)} uom="set" step={0.5} min={0.5} max={20} />
        </Field>
      </FieldGroup>

      <FieldGroup title="Agreed items and rates" icon={Tag} hint="Uniforms, cut kits or hostel essentials (fabric is not listed on an agreement)" cols={1}>
        <LineEditor<FormLine>
          lines={lines}
          onChange={(l) => set("lines", l)}
          blank={blankLine}
          addLabel="Add item"
          columns={[
            {
              label: "Item (uniform / kit / essential)",
              render: (l, u) => (
                <ItemPicker
                  value={l.item_id}
                  selectedLabel={l.item_name}
                  types={["garment", "cut_kit", "essential", "accessory"]}
                  onChange={(it) => u({ item_id: it?.id ?? null, item_name: it?.name, uom: it?.uom })}
                />
              ),
            },
            {
              label: "Size",
              width: "w-28 min-w-[7rem]",
              render: (l, u) => <Input aria-label="Size (empty = every size)" value={l.size ?? ""} onChange={(e) => u({ size: e.target.value })} placeholder="All sizes" />,
            },
            {
              label: "Agreed rate ₹",
              width: "w-36 min-w-[9rem]",
              align: "right",
              render: (l, u) => <MoneyInput value={l.rate} onChange={(v) => u({ rate: v })} />,
            },
            {
              label: "School's estimate",
              width: "w-48 min-w-[12rem]",
              align: "right",
              render: (l, u) => (
                <NumberStepper
                  value={l.est_qty}
                  onChange={(v) => u({ est_qty: v })}
                  placeholder={String(plannedPieces)}
                  uom={l.uom}
                  min={0}
                />
              ),
            },
          ]}
        />
      </FieldGroup>

      <FieldGroup title="More details" collapsible summary={[form.party_name && `Billing: ${form.party_name}`, form.notes && "Notes", form.terms && "Terms"].filter(Boolean).join(" · ") || undefined}>
        <Field label="Billing contact" hint="Defaults to the school's contact" className="sm:col-span-2">
          <PartyPicker
            value={form.party_id}
            selectedLabel={form.party_name}
            role="customers"
            onChange={(p) => setForm({ ...form, party_id: p?.id ?? null, party_name: p?.name ?? "" })}
          />
        </Field>
        <Field label="Notes">
          <Textarea rows={2} value={form.notes} onChange={(e) => set("notes", e.target.value)} placeholder="Annual uniform & sports kit agreement" />
        </Field>
        <Field label="Terms">
          <Textarea rows={2} value={form.terms} onChange={(e) => set("terms", e.target.value)} placeholder="Delivery schedule, stall dates, payment terms…" />
        </Field>
      </FieldGroup>
    </FormDialog>
  );
}

export function AgreementDrawer({
  id,
  onClose,
  onChanged,
  onOpenAgreement,
  onEdit,
}: {
  id: number | null;
  onClose: () => void;
  onChanged?: () => void;
  onOpenAgreement?: (newId: number) => void;
  onEdit?: (a: AgreementDetail) => void;
}) {
  const { can } = useAuth();
  const { stockLocations } = useReference();
  const navigate = useNavigate();
  const warehouse = stockLocations.find((l) => l.type === "warehouse")?.id ?? undefined;
  const { data: a, loading, error, reload } = useRecord<AgreementDetail>("/school-agreements", id);
  const [planNonce, setPlanNonce] = useState(0);
  const plan = useFetch<PlanData>(id ? `/school-agreements/${id}/plan` : null, { n: planNonce, v: a?.version });
  const [renewOpen, setRenewOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [applying, setApplying] = useState(false);

  const refresh = () => {
    void reload();
    setPlanNonce((n) => n + 1);
    onChanged?.();
  };
  const openAgreement = (newId: number) =>
    onOpenAgreement ? onOpenAgreement(newId) : navigate(`/schools/agreements/${newId}`);
  const editAgreement = (ag: AgreementDetail) =>
    onEdit ? onEdit(ag) : navigate(generatePath("/schools/agreements/:id/edit", { id: String(ag.id) }));

  const applyRates = async () => {
    if (!a) return;
    setApplying(true);
    try {
      const r = await api.post(`/school-agreements/${a.id}/apply-rates`, {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(r.message ?? "Agreed rates written to price rules");
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setApplying(false);
    }
  };

  const live = !!a && a.state !== "cancelled";
  const canPrice = live && can("schools.manage") && can("prices.manage");
  const canRenew = live && !a.renewed_to_id && can("schools.manage");
  const endsSoon = !!a && a.state === "active" && a.days_left < 90 && !a.renewed_to_id;
  const rateChanged = !!a && a.lines.some((l) => l.price_rule_id && l.rule_active && Number(l.rule_rate) !== Number(l.rate));
  const noJobCard = !!plan.data && !plan.data.production_plan;
  /** The one thing to do now. Its button stands in the next step only, the others stay among the actions. */
  const todo: "rates" | "renew" | "plan" | null = !a || !live ? null
    : canPrice && a.state !== "expired" && (!a.rates_applied_at || rateChanged) ? "rates"
      : canRenew && (endsSoon || a.state === "expired") ? "renew"
        : a.state !== "expired" && noJobCard && can("production.plan") ? "plan" : null;
  const endsText = a ? `Ends in ${a.days_left} days — renew it now so next season's production can start the day this season ends.` : "";
  const step: NextStep | null = !a || !todo ? null
    : todo === "rates" ? { title: rateChanged ? "Apply the changed rates" : "Use the agreed rates in sales", detail: rateChanged ? "A rate changed after it was applied: orders still take the old one." : "Sales do not use them until they are applied as price rules.", action: "rates" }
      : todo === "renew" ? { title: "Renew this agreement", detail: a.state === "expired" ? "It has ended. Renewing copies its items and rates into a new period." : endsText, action: "renew" }
        : { title: "Create the School Job Card", detail: "No School Job Card is in force for this school yet — the quantities below are worked from the agreement.", action: "plan" };
  const planned = a ? Math.ceil(a.expected_strength * (1 + a.buffer_pct / 100)) : 0;

  return (
    <RecordDrawer
      open={id !== null}
      onOpenChange={(o) => !o && onClose()}
      loading={loading}
      error={error}
      wide
      icon={Handshake}
      eyebrow={a ? "School agreement" : undefined}
      title={a?.agreement_no ?? "Agreement"}
      badge={a && <StatusBadge value={a.state} />}
      subtitle={a?.school_name}
      facts={a ? [
        { icon: School, label: "School", value: a.school_code, href: `/schools?school=${a.school_id}` },
        { icon: CalendarDays, label: "Period", value: `${formatDate(a.start_date)} – ${formatDate(a.end_date)}` },
        { icon: ReceiptText, label: "Billing contact", value: a.party_name ?? a.school_name },
      ] : undefined}
      figures={a ? [
        { label: "Students expected", value: a.expected_strength.toLocaleString("en-IN"), sub: `${a.sets_per_student} set per student`, icon: GraduationCap },
        { label: "Students planned", value: planned.toLocaleString("en-IN"), sub: `with ${a.buffer_pct}% buffer`, icon: UsersRound },
        { label: "Estimated value", value: a.est_value ? inr(a.est_value) : "—", sub: !a.est_value ? "no estimates yet" : a.lines_without_estimate ? `${a.lines_without_estimate} item(s) have no estimate yet` : "from the school's estimates", icon: IndianRupee },
        { label: "Time left", value: a.state === "active" ? `${a.days_left} days` : a.state === "upcoming" ? `Starts in ${a.days_to_start} days` : a.state === "expired" ? "Ended" : "Cancelled", icon: CalendarClock, tone: endsSoon ? "warn" : "default" },
      ] : undefined}
      next={step ? <NextStepBanner step={step} action={
        todo === "rates" ? <Button onClick={applyRates} disabled={applying}><Tag className="h-4 w-4" /> Use these rates as price rules</Button>
          : todo === "renew" ? <Button onClick={() => setRenewOpen(true)}><RefreshCw className="h-4 w-4" /> Renew</Button>
            : <Button onClick={() => navigate(`/production/plans/new?school_id=${plan.data!.school_id}`)}><Factory className="h-4 w-4" /> Create School Job Card</Button>
      } /> : undefined}
      side={a ? <>
        <Panel title="Details">
          <Facts cols={2} items={[
            ["Price rules", a.rates_applied_at ? `Applied ${formatDateTime(a.rates_applied_at)}` : "Not applied yet"],
            ...(a.renewed_from_no && a.renewed_from_id ? [["Renewed from", <button key="rf" type="button" className="cursor-pointer font-medium text-primary hover:underline" onClick={() => openAgreement(a.renewed_from_id!)}>{a.renewed_from_no}</button>]] as [string, ReactNode][] : []),
            ...(a.renewed_to_no && a.renewed_to_id ? [["Renewed as", <button key="rt" type="button" className="cursor-pointer font-medium text-primary hover:underline" onClick={() => openAgreement(a.renewed_to_id!)}>{a.renewed_to_no}</button>]] as [string, ReactNode][] : []),
          ]} />
        </Panel>
        {a.notes && <Panel title="Notes"><p className="whitespace-pre-wrap text-sm">{a.notes}</p></Panel>}
        {a.terms && <Panel title="Terms"><p className="whitespace-pre-wrap text-sm">{a.terms}</p></Panel>}
        <Panel title="Signed copy and files"><AttachmentsPanel entityType="school_agreement" entityId={a.id} title="Files" /></Panel>
      </> : undefined}
      actions={
        a && (
          <>
            <Button size="sm" variant="outline" onClick={() => openPrintPreview(`/print/school-agreements/${a.id}`, a.agreement_no)}>
              <Printer className="h-4 w-4" /> Print
            </Button>
            {canPrice && todo !== "rates" && (
              <Button size="sm" variant="outline" onClick={applyRates} disabled={applying}>
                <Tag className="h-4 w-4" /> Use these rates as price rules
              </Button>
            )}
            {a.state !== "cancelled" && can("schools.manage") && (
              <Button size="sm" variant="outline" onClick={() => editAgreement(a)}>
                <Pencil className="h-4 w-4" /> Edit
              </Button>
            )}
            {canRenew && todo !== "renew" && (
              <Button size="sm" variant="outline" onClick={() => setRenewOpen(true)}>
                <RefreshCw className="h-4 w-4" /> Renew
              </Button>
            )}
            {a.state !== "cancelled" && can("schools.manage") && (
              <Button size="sm" variant="destructiveOutline" onClick={() => setCancelOpen(true)}>
                <Ban className="h-4 w-4" /> Cancel
              </Button>
            )}
          </>
        )
      }
    >
      {a && (
        <>
          {a.state === "cancelled" && (
            <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              Cancelled{a.cancelled_by_name ? ` by ${a.cancelled_by_name}` : ""}
              {a.cancelled_at ? ` on ${formatDateTime(a.cancelled_at)}` : ""}: {a.cancel_reason}
            </p>
          )}

          {endsSoon && todo !== "renew" && (
            <p className="flex items-center gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {endsText}
            </p>
          )}

          {plan.data?.production_plan ? (
            <p className="rounded-lg border bg-muted/30 px-3 py-2 text-sm">
              The quantities below follow School Job Card{" "}
              <Link className="font-medium underline" to={`/production/plans/${plan.data.production_plan.id}`}>{plan.data.production_plan.plan_no} (rev {plan.data.production_plan.revision}, {plan.data.production_plan.season})</Link>.
              Release work on the School Job Card so what is planned stays in one place.
            </p>
          ) : (
            can("production.plan") && plan.data && todo !== "plan" && (
              <p className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-sm">
                No School Job Card is in force for this school yet — the quantities below are worked from the agreement.
                <Button size="sm" variant="outline" onClick={() => navigate(`/production/plans/new?school_id=${plan.data!.school_id}`)}>Create School Job Card</Button>
              </p>
            )
          )}

          <DrawerSection
            title="Pre-season plan"
            action={
              plan.data && (
                <span className="text-xs text-muted-foreground">
                  {plan.data.expected_strength.toLocaleString("en-IN")} × (1 + {plan.data.buffer_pct}%) × {plan.data.sets_per_student} set ={" "}
                  <strong>{plan.data.students_planned.toLocaleString("en-IN")} students</strong>
                </span>
              )
            }
          >
            {plan.loading && !plan.data ? (
              <p className="py-6 text-center text-sm text-muted-foreground">Calculating pre-season plan…</p>
            ) : plan.data ? (
              <div className="space-y-3">
                <FigureRow items={plan.data.totals.flatMap((t) => {
                  const unit = plan.data!.totals.length > 1 ? ` (${UOM_LONG[t.uom] ?? t.uom})` : "";
                  return [
                    { label: `Expected${unit}`, value: qty(t.expected, t.uom) },
                    { label: `In stock, all locations${unit}`, value: qty(t.stock, t.uom) },
                    { label: `Open work cards${unit}`, value: qty(t.open_jobs, t.uom) },
                    { label: `Still to make or buy${unit}`, value: qty(t.shortfall, t.uom), tone: t.shortfall > 0 ? "warn" as const : "good" as const },
                  ];
                })} />

                <MiniTable
                  rows={plan.data.lines}
                  empty="No items on this agreement"
                  columns={[
                    {
                      label: "Item & size split",
                      render: (l) => (
                        <div className="space-y-1">
                          <div>
                            <strong>{l.item_name}</strong>{" "}
                            <span className="font-mono text-xs text-muted-foreground">{l.sku}</span>
                            <span className="block text-xs text-muted-foreground">
                              Agreed {inr(l.rate)} · {l.basis === "estimate" ? "School estimate" : l.basis === "plan" ? "School Job Card" : "Strength × buffer"}
                            </span>
                          </div>
                          {l.sizes.length > 0 && (
                            <div className="flex flex-wrap gap-1 pt-0.5">
                              {l.sizes.map((s) => (
                                <span
                                  key={s.variant_id}
                                  className="inline-flex items-center gap-1 rounded border bg-muted/40 px-1.5 py-0.5 text-xs tabular-nums"
                                  title={`Stock: ${s.stock} · Open jobs: ${s.open_jobs} · Sold before: ${s.sold_before}`}
                                >
                                  <strong>{s.size || "Std"}:</strong>{" "}
                                  <span className={s.suggested > 0 ? "font-semibold text-destructive" : "text-muted-foreground"}>
                                    {s.suggested > 0 ? `+${s.suggested}` : "ok"}
                                  </span>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      ),
                    },
                    { label: "Expected", align: "right", render: (l) => qty(l.expected, l.uom) },
                    {
                      label: "In stock",
                      align: "right",
                      render: (l) => (
                        <span title={`WH ${l.stock.warehouse} · Shop ${l.stock.shop} · Stall ${l.stock.stall} · Unit ${l.stock.unit}`}>
                          {qty(l.stock.total, l.uom)}
                          <span className="block text-xs text-muted-foreground">
                            Warehouse {l.stock.warehouse} · shop {l.stock.shop}
                          </span>
                          {l.open_jobs.qty > 0 && (
                            <span className="block text-xs text-muted-foreground">
                              + {qty(l.open_jobs.qty, l.uom)} on {l.open_jobs.cards.map((c) => c.wo_no).join(", ")}
                            </span>
                          )}
                        </span>
                      ),
                    },
                    {
                      label: "Still needed",
                      align: "right",
                      render: (l) => (
                        <span className={l.shortfall > 0 ? "font-semibold text-destructive" : "text-success"}>
                          {qty(l.shortfall, l.uom)}
                          <span className="block text-xs font-normal text-muted-foreground">{l.covered_pct}% covered</span>
                        </span>
                      ),
                    },
                    {
                      label: "",
                      render: (l) => {
                        if (l.shortfall <= 0) return <span className="text-xs text-success">Covered</span>;
                        const firstSize = l.sizes.find((s) => s.suggested > 0) ?? l.sizes[0];
                        return (
                          <div className="flex flex-col items-start gap-1.5">
                            {plan.data?.production_plan && ["garment", "cut_kit"].includes(l.item_type) && can("production.manage") && (
                              <Button size="sm" variant="outline" onClick={() => navigate(`/production/plans/${plan.data!.production_plan!.id}`)}>
                                <Factory className="h-3.5 w-3.5" /> Open job card
                              </Button>
                            )}
                            {!plan.data?.production_plan && ["garment", "cut_kit"].includes(l.item_type) && can("production.manage") && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  navigate("/production/work-orders/new", {
                                    state: {
                                      prefillWo: {
                                        item_id: l.item_id,
                                        item_name: l.item_name,
                                        school_id: plan.data!.school_id,
                                        receipt_location_id: warehouse,
                                        lines: l.sizes
                                          .filter((s) => s.suggested > 0)
                                          .map((s) => ({ variant_id: s.variant_id, qty: s.suggested })),
                                      },
                                    },
                                  })
                                }
                              >
                                <Factory className="h-3.5 w-3.5" /> Start work card
                              </Button>
                            )}
                            {firstSize && can("purchase.manage") && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  navigate("/purchase/orders/new", {
                                    state: {
                                      prefillPo: {
                                        variant_id: firstSize.variant_id,
                                        label: `${l.item_name}${firstSize.size ? ` · ${firstSize.size}` : ""}`,
                                        uom: l.uom,
                                        qty: l.shortfall,
                                        // Every size that still needs cover, with its own quantity (the PO form takes them all).
                                        lines: l.sizes.filter((z) => z.suggested > 0).map((z) => ({ variant_id: z.variant_id, label: `${l.item_name}${z.size ? ` · ${z.size}` : ""}`, uom: l.uom, qty: z.suggested })),
                                      },
                                    },
                                  })
                                }
                              >
                                <ShoppingCart className="h-3.5 w-3.5" /> Create PO
                              </Button>
                            )}
                          </div>
                        );
                      },
                    },
                  ]}
                />
              </div>
            ) : null}
          </DrawerSection>

          <DrawerSection title="Agreed items and price rules">
            <MiniTable
              rows={a.lines}
              columns={[
                {
                  label: "Item",
                  render: (l) => (
                    <span>
                      {l.item_name}{l.size ? <span className="ml-1 rounded bg-muted px-1.5 py-0.5 text-xs">size {l.size}</span> : <span className="ml-1 text-xs text-muted-foreground">all sizes</span>}
                      <span className="block font-mono text-xs text-muted-foreground">{l.sku}</span>
                    </span>
                  ),
                },
                { label: "List rate", align: "right", render: (l) => inr(l.base_rate) },
                { label: "Agreed rate", align: "right", render: (l) => <strong>{inr(l.rate)}</strong> },
                {
                  label: "Estimate",
                  align: "right",
                  render: (l) => (l.est_qty !== null ? qty(l.est_qty, l.uom) : <span className="text-xs text-muted-foreground">By strength</span>),
                },
                {
                  label: "Price rule (school channel)",
                  render: (l) =>
                    l.price_rule_id ? (
                      <span className="text-xs">
                        <StatusBadge value={l.rule_active ? "active" : "inactive"} label={l.rule_active ? `Active · ${inr(l.rule_rate)}` : "Switched off"} />
                        {l.rule_active && Number(l.rule_rate) !== Number(l.rate) && (
                          <span className="ml-1.5 text-warning">Rate changed — apply again</span>
                        )}
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">Not applied yet</span>
                    ),
                },
              ]}
            />
          </DrawerSection>

        </>
      )}

      {a && renewOpen && (
        <RenewDialog
          agreement={a}
          onClose={() => setRenewOpen(false)}
          onDone={(newId) => {
            setRenewOpen(false);
            openAgreement(newId);
          }}
        />
      )}

      {a && cancelOpen && (
        <ReasonDialog
          title={`Cancel ${a.agreement_no}`}
          submit="Cancel agreement"
          description="Cancelling switches off the price rules created from this agreement."
          onClose={() => setCancelOpen(false)}
          onSubmit={async (reason, idempotencyKey) => {
            const r = await api.post(`/school-agreements/${a.id}/cancel`, { reason }, { idempotencyKey });
            setCancelOpen(false);
            refresh();
            return r;
          }}
        />
      )}
    </RecordDrawer>
  );
}

function RenewDialog({
  agreement,
  onClose,
  onDone,
}: {
  agreement: AgreementDetail;
  onClose: () => void;
  onDone: (newId: number) => void;
}) {
  const nextStart = addDaysIso(agreement.end_date, 1) ?? todayIso();
  const months = monthsBetween(agreement.start_date, agreement.end_date) ?? 12;
  const [f, setF] = useState({
    start_date: nextStart,
    end_date: addMonthsIso(nextStart, months) ?? "",
    expected_strength: String(agreement.expected_strength),
    buffer_pct: String(agreement.buffer_pct),
  });
  const periodErr = agreementPeriodError(f.start_date, f.end_date);

  return (
    <FormDialog size="sm"
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Renew ${agreement.agreement_no}`}
      submitLabel="Renew agreement"
      disabled={!!periodErr}
      description={`Starts the day after ${agreement.agreement_no} ends and copies all ${agreement.lines.length} agreed items and rates so next season's production can start immediately.`}
      onSubmit={async ({ idempotencyKey }) => {
        const r = await api.post<{ id: number }>(
          `/school-agreements/${agreement.id}/renew`,
          {
            start_date: f.start_date,
            end_date: f.end_date,
            expected_strength: Number(f.expected_strength || 0),
            buffer_pct: Number(f.buffer_pct || 0),
          },
          { idempotencyKey },
        );
        onDone(r.data.id);
        return r;
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <div className="col-span-2 space-y-1">
          <DateRangeInput
            from={f.start_date}
            to={f.end_date}
            presets={[]}
            onChange={(start_date, end_date) => setF({ ...f, start_date, end_date })}
          />
          {periodErr && <p className="text-xs text-destructive">{periodErr}</p>}
        </div>
        <Field label="Expected strength">
          <NumberStepper value={f.expected_strength} onChange={(v) => setF({ ...f, expected_strength: v })} step={50} min={0} />
        </Field>
        <Field label="Buffer %">
          <NumberStepper value={f.buffer_pct} onChange={(v) => setF({ ...f, buffer_pct: v })} uom="%" step={5} min={0} max={200} />
        </Field>
      </div>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <CalendarClock className="h-3.5 w-3.5" />
        Planned students for next season:{" "}
        <strong>{Math.ceil(Number(f.expected_strength || 0) * (1 + Number(f.buffer_pct || 0) / 100)).toLocaleString("en-IN")}</strong>
      </p>
    </FormDialog>
  );
}
