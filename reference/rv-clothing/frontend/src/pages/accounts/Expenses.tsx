import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Ban, CalendarClock, CalendarDays, Check, FolderKanban, IndianRupee, MapPin, Paperclip, Pencil, Percent, Plus, ReceiptText, RefreshCw, Send, Tag, Truck, Upload, X } from "lucide-react";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { StatusBadge } from "@/components/StatusBadge";
import { Screen, TabbedList, FigureRow } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { RecordDrawer, DrawerSection, Facts } from "@/components/erp/RecordDrawer";
import { MiniTable } from "@/components/erp/MiniTable";
import { FormSummary } from "@/components/erp/FormSections";
import { NextStepBanner, type NextStep } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { LocationSelect, PartyPicker, StaffSelect, pickerPage, useAsyncOptions, type PartyHit } from "@/components/erp/Pickers";
import { RecordCombobox, type ComboOption } from "@/components/RecordCombobox";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { ChoiceChips, CodeInput, DateInput, FieldGroup, MoneyInput, MonthInput, NumberStepper, PercentInput, SegmentedControl, SwitchRow } from "@/components/forms";
import { ListExport } from "@/components/raymond/ListExport";
import type { ExportSpec } from "@/lib/exportColumns";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/contexts/AuthContext";
import { ownerSelfApproves } from "@/lib/permissions";
import { useServerList } from "@/hooks/useServerList";
import { useOpenRedirect } from "@/hooks/useOpenRedirect";
import { api, listFetcher } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { askReason, confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { filesApi, preparePhoto } from "@/lib/api/files";
import { formatDate, humanise, inr, todayIso } from "@/lib/format";
import { modeWord } from "@/pages/accounts/words";
import type { CountsSummary, FileEntityType, FileRow } from "@/types/common";
import { toast } from "sonner";
import { versionOf } from "@/lib/editVersion";

const EXPENSE_ENTITY = "expense" as unknown as FileEntityType;

export interface ExpenseCategory {
  id: number;
  name: string;
  tally_ledger: string | null;
  is_active: boolean;
  uses: number;
}

export interface MoneyAccountOption {
  id: number;
  code: string;
  name: string;
  type: "cash" | "bank" | "upi" | "card";
  is_active: boolean;
}

interface ExpenseRow {
  id: number;
  exp_no: string;
  expense_date: string;
  category_id: number;
  category_name: string;
  location_id: number | null;
  location_name: string | null;
  account_id: number | null;
  account_name: string | null;
  description: string;
  taxable: number;
  tax_amount: number;
  total: number;
  vendor_party_id: number | null;
  vendor_name: string | null;
  vendor_gstin: string | null;
  bill_no: string | null;
  itc_eligible: number;
  require_evidence?: boolean;
  method: string;
  status: string;
  approval_id: number | null;
  created_by: number;
  created_by_name: string | null;
  cancel_reason?: string | null;
  files: number;
  staff_id: number | null;
  staff_name: string | null;
  ref_type: ExpenseRefType | null;
  ref_id: number | null;
  ref_label: string | null;
  ref_url: string | null;
}

/** What an expense can be linked to (phase 6, A1) — the same list as the server's ExpenseController::REF_TYPES. */
type ExpenseRefType = "school" | "lead" | "visit" | "task" | "job_card" | "order" | "campaign";

const REF_TYPE_OPTIONS: { value: ExpenseRefType; label: string }[] = [
  { value: "school", label: "School" },
  { value: "lead", label: "Lead" },
  { value: "visit", label: "Field visit" },
  { value: "task", label: "Task" },
  { value: "job_card", label: "Work card" },
  { value: "order", label: "Sales order" },
  { value: "campaign", label: "Campaign" },
];

const refTypeLabel = (t: string | null | undefined) => REF_TYPE_OPTIONS.find((o) => o.value === t)?.label ?? humanise(t ?? "");

/** A link target on the server, e.g. `/schools?school=3` — rendered as an in-app link when there is one. */
function RefLink({ row }: { row: Pick<ExpenseRow, "ref_type" | "ref_label" | "ref_url"> }) {
  if (!row.ref_type) return <span className="text-muted-foreground">—</span>;
  const text = row.ref_label || refTypeLabel(row.ref_type);
  return row.ref_url ? (
    <Link to={row.ref_url} onClick={(e) => e.stopPropagation()} className="text-primary hover:underline">
      {text}
    </Link>
  ) : (
    <span>{text}</span>
  );
}

interface RefHit {
  id: number;
  label: string;
}

/** Search box for the record an expense is for: asks /expense-refs for the chosen type, newest first. */
function ExpenseRefPicker({
  type,
  value,
  selectedLabel,
  onChange,
}: {
  type: ExpenseRefType;
  value: number | null;
  selectedLabel?: string | null;
  onChange: (hit: RefHit | null) => void;
}) {
  const { rows, loading, search, loadMore, hasMore, total } = useAsyncOptions<RefHit>(
    (q, page) => pickerPage<RefHit>("/expense-refs", { type, q: q || undefined }, page, "limit"), [type],
  );
  const [picked, setPicked] = useState<RefHit | null>(null);
  useEffect(() => {
    setPicked(null);
  }, [type]);

  const current = value ? String(value) : "";
  const options: ComboOption[] = rows.map((r) => ({ value: String(r.id), label: r.label }));
  const selectedOption =
    picked && String(picked.id) === current ? { value: current, label: picked.label } : selectedLabel && current ? { value: current, label: selectedLabel } : null;
  return (
    <RecordCombobox
      value={current}
      options={options}
      onSearch={search}
      onLoadMore={loadMore}
      hasMore={hasMore}
      total={total}
      loading={loading}
      selectedOption={selectedOption}
      placeholder={`Search ${refTypeLabel(type).toLowerCase()}…`}
      onChange={(v) => {
        const hit = rows.find((r) => String(r.id) === v) ?? null;
        setPicked(hit);
        onChange(hit);
      }}
    />
  );
}

interface ExpenseSummary extends CountsSummary {
  by_category?: { category_id: number; name: string; n: number; total: number; tax: number }[];
  total_posted?: number;
  approval_limit?: number;
}

interface ExpenseDetail extends ExpenseRow {
  approval: {
    request_no: string;
    status: string;
    decision_note: string | null;
    decided_at: string | null;
    decided_by_name: string | null;
  } | null;
}

export interface RecurringExpenseRow {
  id: number;
  category_id: number;
  category_name: string;
  location_id: number | null;
  location_name: string | null;
  account_id: number | null;
  account_name: string | null;
  description: string;
  amount: number;
  tax_rate: number;
  day_of_month: number;
  method: string;
  vendor_party_id: number | null;
  vendor_party_name?: string | null;
  vendor_name: string | null;
  vendor_gstin: string | null;
  itc_eligible?: boolean;
  staff_id: number | null;
  staff_name?: string | null;
  ref_type: ExpenseRefType | null;
  ref_id: number | null;
  ref_label?: string | null;
  ref_url?: string | null;
  require_evidence?: boolean;
  auto_generate?: boolean;
  next_date: string;
  end_date: string | null;
  last_generated_on: string | null;
  active: boolean;
  due: boolean;
  version?: number;
}

const EXPORT_SPEC: ExportSpec = {
  key: "expenses",
  title: "Expenses Register",
  columns: [
    { key: "exp_no", label: "Expense No", value: (r) => (r as ExpenseRow).exp_no },
    { key: "expense_date", label: "Date", value: (r) => (r as ExpenseRow).expense_date },
    { key: "category_name", label: "Category", value: (r) => (r as ExpenseRow).category_name },
    { key: "description", label: "Description", value: (r) => (r as ExpenseRow).description },
    { key: "vendor_name", label: "Supplier", value: (r) => (r as ExpenseRow).vendor_name ?? "" },
    { key: "vendor_gstin", label: "Supplier GSTIN", value: (r) => (r as ExpenseRow).vendor_gstin ?? "" },
    { key: "bill_no", label: "Bill No", value: (r) => (r as ExpenseRow).bill_no ?? "" },
    { key: "taxable", label: "Taxable (₹)", value: (r) => (r as ExpenseRow).taxable },
    { key: "tax_amount", label: "GST (₹)", value: (r) => (r as ExpenseRow).tax_amount },
    { key: "total", label: "Total (₹)", value: (r) => (r as ExpenseRow).total },
    { key: "method", label: "Method", value: (r) => (r as ExpenseRow).method },
    { key: "account_name", label: "Account", value: (r) => (r as ExpenseRow).account_name ?? "" },
    { key: "staff_name", label: "Staff", value: (r) => (r as ExpenseRow).staff_name ?? "" },
    { key: "ref_type", label: "Linked type", value: (r) => ((r as ExpenseRow).ref_type ? refTypeLabel((r as ExpenseRow).ref_type) : "") },
    { key: "ref_label", label: "Linked to", value: (r) => (r as ExpenseRow).ref_label ?? "" },
    { key: "status", label: "Status", value: (r) => (r as ExpenseRow).status },
  ],
};

export default function Expenses() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const viewMode: "expenses" | "recurring" = searchParams.get("view") === "recurring" ? "recurring" : "expenses";
  const setViewMode = (next: "expenses" | "recurring") => {
    const p = new URLSearchParams(searchParams);
    if (next === "recurring") p.set("view", "recurring");
    else p.delete("view");
    setSearchParams(p, { replace: true });
  };

  const [categories, setCategories] = useState<ExpenseCategory[]>([]);
  const [accounts, setAccounts] = useState<MoneyAccountOption[]>([]);
  const [recurringRows, setRecurringRows] = useState<RecurringExpenseRow[]>([]);
  const [loadingRecurring, setLoadingRecurring] = useState(false);

  const list = useServerList<ExpenseRow, ExpenseSummary>(
    listFetcher<ExpenseRow, ExpenseSummary>("/expenses"),
    {
      defaultSort: "date",
      defaultDir: "desc",
      filterKeys: ["status", "category_id", "location_id", "account_id", "month", "staff_id", "ref_type", "ref_id", "from", "to"],
      tabKeys: ["status"],
    },
  );

  useOpenRedirect((id) => `/accounts/expenses/${id}`);
  const [categoriesOpen, setCategoriesOpen] = useState(false);

  const loadRefs = useCallback(async () => {
    try {
      const [cRes, aRes] = await Promise.all([
        api.get<ExpenseCategory[]>("/expense-categories"),
        api.get<MoneyAccountOption[]>("/money-accounts", { active: 1 }),
      ]);
      setCategories(cRes.data ?? []);
      setAccounts(aRes.data ?? []);
    } catch {
      // ignore if user lacks accounts.view (e.g. store manager with expenses.record only)
    }
  }, []);

  const loadRecurring = useCallback(async () => {
    if (!can("accounts.view")) return;
    setLoadingRecurring(true);
    try {
      const r = await api.get<RecurringExpenseRow[]>("/recurring-expenses");
      setRecurringRows(r.data ?? []);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoadingRecurring(false);
    }
  }, [can]);

  useEffect(() => {
    void loadRefs();
  }, [loadRefs]);

  useEffect(() => {
    if (viewMode === "recurring") void loadRecurring();
  }, [viewMode, loadRecurring]);

  const generateDueDrafts = async () => {
    try {
      const res = await api.post<{ generated: number }>("/recurring-expenses/generate", {}, { idempotencyKey: newIdempotencyKey() });
      toast.success(res.message || `${res.data.generated} draft(s) created`);
      void loadRecurring();
      list.reload();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const counts = list.summary?.counts ?? {};
  const totalCount = Object.values(counts).reduce((a, b) => a + b, 0);
  const byCategory = list.summary?.by_category ?? [];

  // What was spent in each category stands in the category filter itself.
  const spent = new Map(byCategory.map((c) => [String(c.category_id), c.total]));
  const categoryOptions = (categories.length ? categories.map((c) => ({ id: String(c.id), name: c.name })) : byCategory.map((c) => ({ id: String(c.category_id), name: c.name })))
    .map((c) => ({ value: c.id, label: spent.has(c.id) ? `${c.name} · ${inr(spent.get(c.id) ?? 0)}` : c.name }));

  const small = "block text-xs text-muted-foreground";
  const columns: Column<ExpenseRow>[] = [
    { key: "no", label: "Expense", sortKey: "no", render: (r) => <span className="inline-flex items-center gap-1.5"><strong>{r.exp_no}</strong>{r.files > 0 && <Paperclip aria-label="Bill photo added" className="h-3 w-3 text-muted-foreground" />}</span> },
    { key: "date", label: "Date", sortKey: "date", render: (r) => formatDate(r.expense_date) },
    { key: "category", label: "Category", sortKey: "category", render: (r) => r.category_name },
    {
      key: "description", label: "Details",
      render: (r) => {
        const more = [r.vendor_name, r.vendor_gstin ? `GSTIN ${r.vendor_gstin}` : null, r.bill_no ? `Bill ${r.bill_no}` : null, r.location_name].filter(Boolean).join(" · ");
        return <><span className="font-medium">{r.description}</span>{more && <small className={small}>{more}</small>}</>;
      },
    },
    { key: "method", label: "Mode", render: (r) => <><StatusBadge value={r.method} />{r.account_name && <small className={small}>{r.account_name}</small>}</> },
    {
      key: "link", minor: true, label: "Staff and work",
      render: (r) => r.staff_name || r.ref_type ? <>
        {r.staff_name && <span>{r.staff_name}</span>}
        {r.ref_type && <small className={small}>{refTypeLabel(r.ref_type)}: <RefLink row={r} /></small>}
      </> : <span className="text-muted-foreground">—</span>,
    },
    {
      key: "total", label: "Total", sortKey: "total", align: "right",
      render: (r) => <><strong>{inr(r.total)}</strong>{r.tax_amount > 0 && <small className={small}>{inr(r.tax_amount)} GST{r.itc_eligible ? "" : ", no credit"}</small>}</>,
    },
    { key: "status", label: "Status", render: (r) => <StatusBadge value={r.status} /> },
  ];

  return (
    <Screen
      code="AC-06"
      title="Expenses & Petty Cash"
      subtitle={viewMode === "recurring" ? "Rent, internet and other costs that come every month" : "Shop and office costs"} description="Record what was spent, add the bill photo, and send large amounts for approval."
      actions={
        <>
          {can("accounts.view") && (
            <Button
              variant={viewMode === "recurring" ? "default" : "outline"}
              onClick={() => setViewMode(viewMode === "recurring" ? "expenses" : "recurring")}
            >
              <CalendarClock className="mr-1.5 h-4 w-4" />
              {viewMode === "recurring" ? "Back to expenses" : "Monthly expenses"}
            </Button>
          )}
          {can("accounts.manage") && (
            <Button variant="outline" onClick={() => setCategoriesOpen(true)}>
              <FolderKanban className="mr-1.5 h-4 w-4" /> Categories
            </Button>
          )}
          {(can("expenses.record") || can("accounts.manage")) && (
            <Button onClick={() => navigate("/accounts/expenses/new")}>
              <Plus className="mr-1.5 h-4 w-4" /> Record expense
            </Button>
          )}
          <ListExport spec={EXPORT_SPEC} list={list} />
        </>
      }
    >
      <FigureRow
        items={[
          { label: "Spent", value: inr(list.summary?.total_posted ?? 0), tone: "warn" },
          { label: "Waiting for approval", value: counts.pending_approval ?? 0, tone: (counts.pending_approval ?? 0) > 0 ? "warn" : "default" },
          { label: "Drafts", value: counts.draft ?? 0 },
          {
            label: "Approval needed above",
            value: (list.summary?.approval_limit ?? 0) > 0 ? inr(list.summary?.approval_limit ?? 0) : "No limit",
          },
        ]}
      />

      {viewMode === "recurring" ? (
        <Panel title="Monthly expenses" subtitle="When one is due it makes a draft, so you can check the bill before it is posted."
          action={can("accounts.manage") ? <>
            <Button variant="outline" size="sm" onClick={() => void generateDueDrafts()}><RefreshCw className="h-3.5 w-3.5" /> Make due drafts</Button>
            <Button size="sm" onClick={() => navigate("/accounts/expenses/recurring/new")}><Plus className="h-3.5 w-3.5" /> New monthly expense</Button>
          </> : undefined}>
          {loadingRecurring ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Loading…</p>
          ) : (
            <MiniTable
              rows={recurringRows}
              defaultSort={null}
              defaultDir="asc"
              empty="No monthly expenses yet"
              columns={[
                { label: "Category", render: (r) => <span className="font-medium">{r.category_name}</span> },
                {
                  label: "Details",
                  render: (r) => (
                    <div>
                      <div className="font-medium text-foreground">{[r.description, r.vendor_name || r.vendor_party_name].filter(Boolean).join(" · ")}</div>
                      {(r.vendor_gstin || r.require_evidence || r.auto_generate) && (
                        <div className="text-xs text-muted-foreground">
                          {[
                            r.vendor_gstin ? `GSTIN ${r.vendor_gstin}` : null,
                            r.itc_eligible === false ? "no GST credit" : null,
                            r.require_evidence ? "Bill photo needed" : null,
                            r.auto_generate ? "Draft made by itself" : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                      )}
                    </div>
                  ),
                },
                {
                  label: "Location and work",
                  render: (r) => (
                    <div className="text-xs">
                      <div>{r.location_name || "Head office"}</div>
                      {(r.staff_name || r.ref_type) && (
                        <div className="text-muted-foreground">
                          {[r.staff_name, r.ref_type ? `${refTypeLabel(r.ref_type)}: ${r.ref_label || `#${r.ref_id}`}` : null].filter(Boolean).join(" · ")}
                        </div>
                      )}
                    </div>
                  ),
                },
                { label: "Day", render: (r) => `Day ${r.day_of_month}` },
                {
                  label: "Next due",
                  sortKey: "next_date",
                  render: (r) => (
                    <div>
                      <div>{formatDate(r.next_date)}</div>
                      {r.end_date && <div className="text-xs text-muted-foreground">Until {formatDate(r.end_date)}</div>}
                    </div>
                  ),
                },
                { label: "Amount", align: "right", render: (r) => `${inr(r.amount)}${r.tax_rate > 0 ? ` + ${r.tax_rate}% GST` : ""}` },
                {
                  label: "Status",
                  render: (r) =>
                    !r.active ? (
                      <Badge variant="secondary">Inactive</Badge>
                    ) : r.due ? (
                      <Badge variant="default">Due now</Badge>
                    ) : (
                      <Badge variant="outline">Scheduled</Badge>
                    ),
                },
                {
                  label: "",
                  align: "right",
                  render: (r) =>
                    can("accounts.manage") ? (
                      <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => navigate(`/accounts/expenses/recurring/${r.id}/edit`, { state: { recurring: r } })}>
                        Edit
                      </Button>
                    ) : null,
                },
              ]}
            />
          )}
        </Panel>
      ) : (
        <TabbedList>
          <ListTabs
            ariaLabel="Status"
            value={list.filters.status || ""}
            onValueChange={(v) => list.setFilter("status", v)}
            tabs={[
              { value: "", label: "All", count: totalCount },
              { value: "posted", label: "Posted", count: counts.posted },
              { value: "pending_approval", label: "To approve", count: counts.pending_approval },
              { value: "draft", label: "Drafts", count: counts.draft },
              { value: "rejected", label: "Rejected", count: counts.rejected },
              { value: "cancelled", label: "Cancelled", count: counts.cancelled },
            ]}
          />
          <ListShell
            list={list}
            columns={columns}
            searchPlaceholder="Expense, details, supplier or bill…"
            rowHref={(r) => `/accounts/expenses/${r.id}`}
            rowLabel={(r) => r.exp_no}
            empty="No expenses recorded"
            itemLabel="expenses"
            mainFilter={<>
              <NativeSelect aria-label="Category" value={list.filters.category_id ?? ""} onChange={(v) => list.setFilter("category_id", v)} placeholder="All categories" options={categoryOptions} />
              <MonthInput aria-label="Month" value={list.filters.month ?? ""} onChange={(v) => list.setFilter("month", v)} quick={false} className="[&_input]:w-36" />
              {list.filters.ref_id && (
                <Button size="sm" variant="outline" onClick={() => list.setFilter("ref_id", "")}><X className="h-3.5 w-3.5" /> One record only</Button>
              )}
              {(list.filters.from || list.filters.to) && (
                <Button size="sm" variant="outline" onClick={() => list.setFilters({ from: "", to: "" })}>
                  <X className="h-3.5 w-3.5" /> {list.filters.from ? formatDate(list.filters.from) : "…"} to {list.filters.to ? formatDate(list.filters.to) : "…"}
                </Button>
              )}
            </>}
            moreFilters={<>
              <LocationSelect aria-label="Location" value={list.filters.location_id ? Number(list.filters.location_id) : null} onChange={(id) => list.setFilter("location_id", id ? String(id) : "")} placeholder="All locations" />
              <NativeSelect aria-label="Paid from" value={list.filters.account_id ?? ""} onChange={(v) => list.setFilter("account_id", v)} placeholder="All money accounts" options={accounts.map((a) => ({ value: String(a.id), label: a.name }))} />
              <StaffSelect value={list.filters.staff_id ? Number(list.filters.staff_id) : null} onChange={(id) => list.setFilter("staff_id", id ? String(id) : "")} placeholder="All staff" />
              <NativeSelect aria-label="Linked work" value={list.filters.ref_type ?? ""} onChange={(v) => list.setFilters(v ? { ref_type: v } : { ref_type: "", ref_id: "" })} placeholder="Any linked work" options={REF_TYPE_OPTIONS} />
            </>}
          />
        </TabbedList>
      )}

      {/* Categories Management Dialog */}
      {categoriesOpen && (
        <CategoriesDialog
          categories={categories}
          onClose={() => setCategoriesOpen(false)}
          onChanged={() => void loadRefs()}
        />
      )}
    </Screen>
  );
}

export function ExpenseDrawer({
  id,
  onClose,
  onChanged,
}: {
  id: number | null;
  onClose: () => void;
  onChanged?: () => void;
}) {
  const { can, user, role } = useAuth();
  const isOwner = ownerSelfApproves(role ?? user?.role);
  const navigate = useNavigate();
  const [detail, setDetail] = useState<ExpenseDetail | null>(null);
  const [files, setFiles] = useState<FileRow[]>([]);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const loadDetail = useCallback(async (expId: number) => {
    setLoadingDetail(true);
    setDetailError(null);
    try {
      const [res, fList] = await Promise.all([
        api.get<ExpenseDetail>(`/expenses/${expId}`),
        filesApi.list(EXPENSE_ENTITY, expId).catch(() => [] as FileRow[]),
      ]);
      setDetail(res.data);
      setFiles(fList);
    } catch (e) {
      setDetailError(errorMessage(e));
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    if (id) {
      void loadDetail(id);
    } else {
      setDetail(null);
      setFiles([]);
    }
  }, [id, loadDetail]);

  const postDraft = async (expId: number) => {
    if (!(await confirmAction({ title: "Post this expense?", body: "It goes into the books and the cash / bank balance; after this it can only be reversed.", confirmLabel: "Post" }))) return;
    try {
      await api.post(`/expenses/${expId}/post`, {}, { idempotencyKey: newIdempotencyKey() });
      toast.success("Draft expense posted");
      void loadDetail(expId);
      onChanged?.();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const decideApproval = async (approvalId: number, action: "approve" | "reject") => {
    if (action === "approve" && !(await confirmAction({ title: "Approve this expense?", body: "This expense will be posted to the books and the cash or bank balance.", confirmLabel: "Approve & post" }))) return;
    const note = action === "reject" ? await askReason({ title: "Reject expense", label: "Reason for rejecting this expense", submit: "Reject", destructive: true }) : "Approved";
    if (action === "reject" && !note) return;
    try {
      await api.post(`/approvals/${approvalId}/${action}`, { note: note || undefined });
      toast.success(action === "approve" ? "Expense approved & posted" : "Expense rejected");
      if (id) void loadDetail(id);
      onChanged?.();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const cancelExpense = async (expId: number) => {
    const reason = await askReason({ title: "Cancel expense", label: "Reason for cancelling this expense", submit: "Cancel expense", destructive: true });
    if (!reason) return;
    try {
      await api.post(`/expenses/${expId}/cancel`, { reason });
      toast.success("Expense cancelled");
      void loadDetail(expId);
      onChanged?.();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const uploadAttachment = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f || !detail) return;
    try {
      if (f.type.startsWith("image/")) {
        const prep = await preparePhoto(f);
        await filesApi.upload({
          entityType: EXPENSE_ENTITY,
          entityId: detail.id,
          kind: "voucher",
          file: prep.file,
          thumb: prep.thumb,
          idempotencyKey: newIdempotencyKey(),
        });
      } else {
        await filesApi.upload({
          entityType: EXPENSE_ENTITY,
          entityId: detail.id,
          kind: "voucher",
          file: f,
          idempotencyKey: newIdempotencyKey(),
        });
      }
      toast.success("Bill photo added");
      void loadDetail(detail.id);
      onChanged?.();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const mayApprove = !!detail && detail.status === "pending_approval" && !!detail.approval_id && can("expenses.approve") && (detail.created_by !== user?.user_id || isOwner);
  const needsPhoto = !!detail?.require_evidence && files.length === 0;
  const step: NextStep | null = !detail ? null
    : detail.status === "draft" ? (needsPhoto
      ? { title: "Add the bill photo", detail: "This expense cannot be posted without it.", action: "photo" }
      : { title: "Check the draft and post it", detail: "It goes into the books when it is posted.", action: "post" })
      : detail.status === "pending_approval" ? { title: "Waiting for approval", detail: mayApprove ? "It is posted as soon as you approve it." : "It is posted when someone approves it.", action: mayApprove ? "approve" : null }
        : detail.status === "rejected" ? { title: "This expense was rejected", detail: detail.approval?.decision_note || "Correct it with Edit, or leave it.", action: null }
          : detail.status === "cancelled" ? { title: "This expense is cancelled", detail: detail.cancel_reason || "It counts nowhere.", action: null, done: true }
            : files.length === 0 ? { title: "Add the bill photo", detail: "The expense is posted. Only the bill is missing.", action: "photo" }
              : { title: "This expense is posted", detail: "Nothing more to do.", action: null, done: true };
  const photoButton = (main: boolean) => (
    <label className="inline-flex cursor-pointer items-center">
      <input type="file" accept="image/*,application/pdf" className="hidden" onChange={uploadAttachment} />
      <span className={buttonVariants(main ? {} : { variant: "outline", size: "sm" })}>
        <Upload className="h-3.5 w-3.5" /> Add bill photo
      </span>
    </label>
  );

  return (
    <RecordDrawer
      open={id !== null}
      onOpenChange={(o) => !o && onClose()}
      loading={loadingDetail}
        error={detailError}
        title={detail?.exp_no ?? "Expense"}
        subtitle={detail?.description}
        eyebrow="Expense"
        icon={ReceiptText}
        badge={detail && <StatusBadge value={detail.status} />}
        facts={detail ? [
          { icon: CalendarDays, label: "Date", value: formatDate(detail.expense_date) },
          { icon: Tag, label: "Category", value: detail.category_name },
          { icon: MapPin, label: "Location", value: detail.location_name || "Head office" },
        ] : undefined}
        figures={detail ? [
          { label: "Total", value: inr(detail.total), sub: modeWord(detail.method), icon: IndianRupee },
          { label: "Before GST", value: inr(detail.taxable), sub: detail.bill_no ? `Bill ${detail.bill_no}` : "no bill number", icon: ReceiptText },
          { label: "GST", value: inr(detail.tax_amount), sub: detail.tax_amount > 0 ? (detail.itc_eligible ? "GST credit can be taken" : "no GST credit") : "none", icon: Percent },
          { label: "Bill photos", value: files.length, sub: files.length > 0 ? "added" : detail.require_evidence ? "needed before posting" : "none yet", icon: Paperclip, tone: needsPhoto ? "warn" : "default" },
        ] : undefined}
        next={detail && step ? <NextStepBanner step={step} action={
          step.action === "photo" ? photoButton(true)
            : step.action === "post" ? <Button onClick={() => void postDraft(detail.id)}><Send className="h-4 w-4" /> Post expense</Button>
              : step.action === "approve" ? <Button onClick={() => void decideApproval(detail.approval_id!, "approve")}><Check className="h-4 w-4" /> Approve</Button>
                : undefined
        } /> : undefined}
        side={detail ? (
          <Panel title="Details">
            <Facts cols={2} items={[
              ["Supplier", detail.vendor_party_id && detail.vendor_name ? <Link key="v" to={`/purchase/vendors/${detail.vendor_party_id}`} className="font-medium text-primary hover:underline">{detail.vendor_name}</Link> : detail.vendor_name],
              ["Supplier GSTIN", detail.vendor_gstin],
              ["Money account", detail.account_name],
              ["Staff", detail.staff_name],
              ["Linked to", detail.ref_type ? <span key="ref">{refTypeLabel(detail.ref_type)}: <RefLink row={detail} /></span> : null],
              ["Recorded by", detail.created_by_name],
            ]} />
          </Panel>
        ) : undefined}
        actions={
          detail && (
            <>
              {can(["expenses.record", "accounts.manage"]) && (can("accounts.manage") || detail.created_by === user?.user_id) && <Button size="sm" variant="outline" disabled={!["draft", "rejected", "pending_approval"].includes(detail.status)} title={!["draft", "rejected", "pending_approval"].includes(detail.status) ? "Posted expenses cannot be edited. Cancel and re-enter the expense." : undefined} onClick={() => navigate(`/accounts/expenses/${detail.id}/edit`)}><Pencil className="h-4 w-4" /> Edit</Button>}
              {step?.action !== "photo" && photoButton(false)}
              {detail.status === "draft" && step?.action !== "post" && (
                <Button size="sm" variant="outline" onClick={() => void postDraft(detail.id)}>
                  <Send className="h-3.5 w-3.5" /> Post expense
                </Button>
              )}
              {mayApprove && (
                <Button size="sm" variant="destructive" onClick={() => void decideApproval(detail.approval_id!, "reject")}>
                  <X className="h-3.5 w-3.5" /> Reject
                </Button>
              )}
              {["draft", "pending_approval", "posted"].includes(detail.status) &&
                (can("accounts.manage") || (detail.created_by === user?.user_id && detail.status !== "posted")) && (
                  <Button size="sm" variant="destructiveOutline" onClick={() => void cancelExpense(detail.id)}>
                    <Ban className="mr-1.5 h-3.5 w-3.5" /> Cancel
                  </Button>
                )}
            </>
          )
        }
      >
        {detail && (
          <>
            {detail.approval && (
              <DrawerSection title="Approval">
                <Facts
                  cols={3}
                  items={[
                    ["Request", detail.approval.request_no],
                    ["Status", <StatusBadge key="s" value={detail.approval.status} />],
                    ["Decided by", detail.approval.decided_by_name || "Not yet"],
                    ["Note", detail.approval.decision_note || "—"],
                  ]}
                />
              </DrawerSection>
            )}

            <DrawerSection title="Bill photos">
              {files.length === 0 ? (
                <p className="text-xs text-muted-foreground">No bill photo yet.</p>
              ) : (
                <div className="space-y-2">
                  {files.map((f) => (
                    <div key={f.id} className="flex items-center justify-between rounded-lg border px-3 py-2 text-xs">
                      <div>
                        <span className="font-medium">{f.original_name}</span>
                        <span className="ml-2 text-muted-foreground">({Math.round(f.size_bytes / 1024)} KB)</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          onClick={async () => {
                            try {
                              const b = await filesApi.blob(f.id, "full");
                              const url = URL.createObjectURL(b);
                              window.open(url, "_blank", "noopener,noreferrer");
                            } catch (e) {
                              toast.error(errorMessage(e));
                            }
                          }}
                        >
                          View
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs text-destructive"
                          onClick={async () => {
                            try {
                              await filesApi.remove(f.id);
                              void loadDetail(detail.id);
                              onChanged?.();
                            } catch (e) {
                              toast.error(errorMessage(e));
                            }
                          }}
                        >
                          Delete
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </DrawerSection>
          </>
        )}
    </RecordDrawer>
  );
}

/** A new expense as the form starts it. */
// eslint-disable-next-line react-refresh/only-export-components
export const newExpense = (over: Record<string, unknown> = {}): Record<string, any> => ({
  expense_date: todayIso(),
  category_id: "",
  location_id: null as number | null,
  description: "",
  taxable: "",
  tax_amount: "0",
  vendor_party: null as PartyHit | null,
  vendor_name: "",
  vendor_gstin: "",
  bill_no: "",
  itc_eligible: true,
  method: "cash",
  account_id: "",
  draft: false,
  staff_id: null as number | null,
  ref_type: "" as ExpenseRefType | "",
  ref_id: null as number | null,
  ref_label: null as string | null,
  ...over,
});

/** Record an expense: on its own page from AC-06 (ExpenseFormPage); FormDialog draws it as a page there. */
export function ExpenseForm({
  form,
  setForm,
  categories,
  accounts,
  approvalLimit,
  onDone,
}: {
  form: Record<string, any>;
  setForm: (f: Record<string, any> | null) => void;
  categories: ExpenseCategory[];
  accounts: MoneyAccountOption[];
  approvalLimit: number;
  onDone: (id: number) => void;
}) {
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  const [photo, setPhoto] = useState<File | null>(null);

  const total = Number(form.taxable || 0) + Number(form.tax_amount || 0);
  const matchingAccounts = accounts.filter((a) => (form.method === "cash" ? a.type === "cash" : a.type !== "cash"));
  const vendorParty: PartyHit | null = form.vendor_party ?? null;

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && setForm(null)}
      title={form.id ? `Edit ${form.exp_no}` : "Record expense"} confirmSubmit={() => (!form.draft) ? { title: "Record this expense?", body: "It is posted to the money account, or sent for approval when it is above the limit.", confirmLabel: "Record expense" } : null}
      subtitle={approvalLimit > 0 ? `Above ${inr(approvalLimit)} it goes for approval first` : "A shop or office cost"}
      size="md"
      summary={<FormSummary rows={[
        { label: "Before GST", value: inr(Number(form.taxable || 0)) },
        { label: "GST", value: inr(Number(form.tax_amount || 0)) },
        { label: "Total", value: inr(total), strong: true },
      ]}>
        {approvalLimit > 0 && total > approvalLimit && !form.draft && <p className="mt-3 text-sm text-warning">Above {inr(approvalLimit)}, so it goes for approval first.</p>}
      </FormSummary>}
      submitLabel={form.id ? "Save changes" : form.draft ? "Save draft" : "Record expense"}
      successMessage={(r) => (r as { message?: string } | null)?.message || "Expense recorded"}
      onSubmit={async ({ idempotencyKey }) => {
        if (!form.category_id || !String(form.description || "").trim() || Number(form.taxable) <= 0) {
          throw new Error("Fill in the category, details and amount");
        }
        if (form.ref_type && !form.ref_id) {
          throw new Error("Choose the record this expense is for, or clear the link type");
        }
        const body = {
            expense_date: form.expense_date,
            category_id: Number(form.category_id),
            location_id: form.location_id ?? undefined,
            staff_id: form.staff_id ?? undefined,
            ref_type: form.ref_type || undefined,
            ref_id: form.ref_type && form.ref_id ? form.ref_id : undefined,
            description: String(form.description).trim(),
            taxable: Number(form.taxable),
            tax_amount: Number(form.tax_amount || 0),
            vendor_party_id: vendorParty?.id,
            vendor_name: (String(form.vendor_name || "").trim() || vendorParty?.name) ?? undefined,
            vendor_gstin: (String(form.vendor_gstin || "").trim() || vendorParty?.gstin) ?? undefined,
            bill_no: String(form.bill_no || "").trim() || undefined,
            itc_eligible: Boolean(form.itc_eligible),
            method: form.method,
            account_id: form.account_id ? Number(form.account_id) : undefined,
            draft: Boolean(form.draft),
            updated_at: form.updated_at,
          };
        const res = form.id ? await api.put<{ id: number }>(`/expenses/${form.id}`, body, { idempotencyKey }) : await api.post<{ id: number }>("/expenses", body, { idempotencyKey });
        if (photo) {
          try {
            if (photo.type.startsWith("image/")) {
              const prep = await preparePhoto(photo);
              await filesApi.upload({
                entityType: EXPENSE_ENTITY,
                entityId: res.data.id,
                kind: "voucher",
                file: prep.file,
                thumb: prep.thumb,
                idempotencyKey: newIdempotencyKey(),
              });
            } else {
              await filesApi.upload({
                entityType: EXPENSE_ENTITY,
                entityId: res.data.id,
                kind: "voucher",
                file: photo,
                idempotencyKey: newIdempotencyKey(),
              });
            }
          } catch (err) {
            toast.error("Expense saved, but photo upload failed: " + errorMessage(err));
          }
        }
        onDone(res.data.id);
        return res;
      }}
    >
      <FieldGroup title="What was spent" icon={IndianRupee}>
        <Field label="Category" required>
          <NativeSelect
            value={form.category_id}
            onChange={(v) => set("category_id", v)}
            placeholder="Choose category…"
            options={categories.filter((c) => c.is_active).map((c) => ({ value: String(c.id), label: c.name }))}
          />
        </Field>
        <Field label="Date" required>
          <DateInput max={todayIso()} value={form.expense_date} onChange={(v) => set("expense_date", v)} presets={["today", "yesterday"]} />
        </Field>
        <Field label="Details" required className="sm:col-span-2">
          <Input value={form.description} onChange={(e) => set("description", e.target.value)} placeholder="Diesel for generator, courier charges…" />
        </Field>
        <Field label="Amount before GST" required>
          <MoneyInput value={form.taxable} onChange={(v) => set("taxable", v)} />
        </Field>
        <Field label="GST amount">
          <MoneyInput value={form.tax_amount} onChange={(v) => set("tax_amount", v)} />
        </Field>
        <Field label="Mode" required className="sm:col-span-2">
          <ChoiceChips
            value={form.method}
            onChange={(v) => setForm({ ...form, method: String(v), account_id: "" })}
            options={[
              { value: "cash", label: "Cash" },
              { value: "upi", label: "UPI" },
              { value: "bank", label: "Bank transfer" },
              { value: "cheque", label: "Cheque" },
              { value: "card", label: "Card" },
            ]}
          />
        </Field>
        <Field label="Paid from">
          <NativeSelect
            value={form.account_id}
            onChange={(v) => set("account_id", v)}
            placeholder="Usual account for this mode"
            options={matchingAccounts.map((a) => ({ value: String(a.id), label: `${a.name} (${a.code})` }))}
          />
        </Field>
        <Field label="Location">
          <LocationSelect value={form.location_id} onChange={(v) => set("location_id", v)} mine placeholder="Head office" />
        </Field>
      </FieldGroup>

      <FieldGroup title="Supplier and bill" icon={Truck}>
        <Field label="Supplier">
          <PartyPicker
            role="supplier"
            value={vendorParty?.id ?? null}
            selectedLabel={vendorParty?.name}
            onChange={(p) => {
              setForm({
                ...form,
                vendor_party: p,
                ...(p ? { vendor_name: p.name, vendor_gstin: p.gstin || "" } : {}),
              });
            }}
          />
        </Field>
        <Field label="Name on the bill" hint="For a shop that is not in your suppliers">
          <Input value={form.vendor_name} onChange={(e) => set("vendor_name", e.target.value)} placeholder="Shop name" />
        </Field>
        <Field label="Bill number">
          <Input className="max-w-xs" value={form.bill_no} onChange={(e) => set("bill_no", e.target.value)} />
        </Field>
        <Field label="Supplier GSTIN" hint="Needed to take GST credit">
          <CodeInput
            kind="gstin"
            length={15}
            value={form.vendor_gstin}
            onChange={(v) => set("vendor_gstin", v)}
            placeholder="15-digit GSTIN"
          />
        </Field>
        <Field label="Bill photo or PDF" className="sm:col-span-2">
          <Input type="file" accept="image/*,application/pdf" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
        </Field>
      </FieldGroup>

      <FieldGroup title="More details" collapsible forceOpen={Boolean(form.ref_type)}
        summary={[form.staff_id && "Staff", form.ref_type && refTypeLabel(form.ref_type), !form.itc_eligible && "No GST credit", form.draft && "Draft"].filter(Boolean).join(" · ") || undefined}>
        <Field label="Staff">
          <StaffSelect value={form.staff_id} onChange={(v) => set("staff_id", v)} placeholder="Not for one person" />
        </Field>
        <Field label="Linked work">
          <NativeSelect
            value={form.ref_type}
            onChange={(v) => setForm({ ...form, ref_type: v as ExpenseRefType | "", ref_id: null, ref_label: null })}
            placeholder="Not linked to any work"
            options={REF_TYPE_OPTIONS}
          />
        </Field>
        {form.ref_type && (
          <Field label={`${refTypeLabel(form.ref_type)} this expense is for`} required className="sm:col-span-2">
            <ExpenseRefPicker type={form.ref_type} value={form.ref_id} selectedLabel={form.ref_label} onChange={(hit) => setForm({ ...form, ref_id: hit?.id ?? null, ref_label: hit?.label ?? null })} />
          </Field>
        )}
        <div className="space-y-2 sm:col-span-2">
          <SwitchRow label="GST credit can be taken" checked={Boolean(form.itc_eligible)} onChange={(v) => set("itc_eligible", v)} />
          {!form.id && <SwitchRow label="Save as a draft, do not post yet" checked={Boolean(form.draft)} onChange={(v) => set("draft", v)} />}
        </div>
      </FieldGroup>
    </FormDialog>
  );
}

function CategoriesDialog({
  categories,
  onClose,
  onChanged,
}: {
  categories: ExpenseCategory[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const [name, setName] = useState("");
  const [tallyLedger, setTallyLedger] = useState("");

  const toggleActive = async (c: ExpenseCategory) => {
    try {
      await api.put(`/expense-categories/${c.id}`, { is_active: !c.is_active, version: versionOf(c) });
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    // A small setup list: add a head with the form, switch heads on or off in the table (UI guide §4 — FormDialog).
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Expense categories" size="lg" submitLabel="Add category" disabled={!name.trim()}
      description="Each category goes to one Tally ledger."
      onSubmit={async () => {
        const r = await api.post("/expense-categories", { name: name.trim(), tally_ledger: tallyLedger.trim() || undefined });
        toast.success("Category added");
        setName("");
        setTallyLedger("");
        onChanged();
        return { ...r, keepOpen: true, resetDirty: true };
      }}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="New category" required>
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Security Services" />
          </Field>
          <Field label="Tally ledger" hint="Empty = the category name">
            <Input value={tallyLedger} onChange={(e) => setTallyLedger(e.target.value)} placeholder="Security Charges" />
          </Field>
        </div>
        <MiniTable
          rows={categories}
          columns={[
            { label: "Category", render: (c) => <span className="font-medium">{c.name}</span> },
            { label: "Tally ledger", render: (c) => c.tally_ledger || <span className="text-muted-foreground">{c.name}</span> },
            { label: "Uses", align: "right", render: (c) => c.uses },
            {
              label: "Status",
              align: "right",
              render: (c) => (
                <div className="inline-flex items-center gap-2">
                  <Switch checked={c.is_active} onCheckedChange={() => void toggleActive(c)} aria-label={`Active: ${c.name}`} />
                  <span className="text-xs text-muted-foreground">{c.is_active ? "Active" : "Inactive"}</span>
                </div>
              ),
            },
          ]}
        />
    </FormDialog>
  );
}

/** A new recurring expense as the form starts it. */
// eslint-disable-next-line react-refresh/only-export-components
export const newRecurringExpense = (categories: ExpenseCategory[] = []): Record<string, any> => ({
  category_id: categories[0] ? String(categories[0].id) : "",
  description: "",
  amount: "",
  tax_rate: "0",
  day_of_month: "1",
  location_id: null as number | null,
  method: "bank",
  account_id: "",
  vendor_party: null as PartyHit | null,
  vendor_name: "",
  vendor_gstin: "",
  itc_eligible: true,
  staff_id: null as number | null,
  ref_type: "" as ExpenseRefType | "",
  ref_id: null as number | null,
  ref_label: null as string | null,
  require_evidence: false,
  auto_generate: false,
  next_date: todayIso(),
  end_date: "",
  active: true,
});

/** A recurring expense row mapped for editing in RecurringExpenseForm. */
// eslint-disable-next-line react-refresh/only-export-components
export const recurringExpenseToForm = (r: RecurringExpenseRow): Record<string, any> => ({
  id: r.id,
  category_id: String(r.category_id),
  description: r.description ?? "",
  amount: String(r.amount ?? ""),
  tax_rate: String(r.tax_rate ?? 0),
  day_of_month: String(r.day_of_month ?? 1),
  location_id: r.location_id ?? null,
  method: r.method ?? "bank",
  account_id: r.account_id ? String(r.account_id) : "",
  vendor_party: r.vendor_party_id
    ? ({ id: r.vendor_party_id, name: r.vendor_party_name || r.vendor_name || `Supplier #${r.vendor_party_id}`, gstin: r.vendor_gstin } as PartyHit)
    : null,
  vendor_name: r.vendor_name ?? "",
  vendor_gstin: r.vendor_gstin ?? "",
  itc_eligible: r.itc_eligible ?? true,
  staff_id: r.staff_id ?? null,
  ref_type: (r.ref_type ?? "") as ExpenseRefType | "",
  ref_id: r.ref_id ?? null,
  ref_label: r.ref_label ?? null,
  require_evidence: Boolean(r.require_evidence),
  auto_generate: Boolean(r.auto_generate),
  next_date: r.next_date ?? todayIso(),
  end_date: r.end_date ?? "",
  active: r.active ?? true,
  version: versionOf(r),
});

/** Add or edit a recurring expense: on its own page from AC-06 (RecurringExpenseFormPage); FormDialog draws it as a page there. */
export function RecurringExpenseForm({
  form,
  setForm,
  categories,
  accounts,
  onDone,
}: {
  form: Record<string, any>;
  setForm: (f: Record<string, any> | null) => void;
  categories: ExpenseCategory[];
  accounts: MoneyAccountOption[];
  onDone: () => void;
}) {
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  const isEdit = Boolean(form.id);
  const vendorParty: PartyHit | null = form.vendor_party ?? null;
  const matchingAccounts = accounts.filter((a) => (form.method === "cash" ? a.type === "cash" : a.type !== "cash"));

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && setForm(null)}
      title={isEdit ? "Edit monthly expense" : "New monthly expense"}
      subtitle="Makes a draft expense every month"
      description="Nothing is posted by itself. You check each draft and post it."
      size="md"
      summary={<FormSummary rows={[
        { label: "Before GST", value: inr(Number(form.amount || 0)) },
        { label: `GST ${Number(form.tax_rate || 0)}%`, value: inr(Math.round(Number(form.amount || 0) * Number(form.tax_rate || 0)) / 100) },
        { label: "Every month", value: inr(Number(form.amount || 0) + Math.round(Number(form.amount || 0) * Number(form.tax_rate || 0)) / 100), strong: true },
      ]} />}
      submitLabel="Save"
      successMessage="Monthly expense saved"
      onSubmit={async ({ idempotencyKey }) => {
        if (form.ref_type && !form.ref_id) {
          throw new Error("Choose the record this expense is for, or clear the link type");
        }
        const payload = {
          category_id: Number(form.category_id),
          description: String(form.description || "").trim(),
          amount: Number(form.amount),
          tax_rate: Number(form.tax_rate || 0),
          day_of_month: Number(form.day_of_month),
          location_id: form.location_id ?? null,
          method: form.method,
          account_id: form.account_id ? Number(form.account_id) : null,
          vendor_party_id: vendorParty?.id ?? null,
          vendor_name: (String(form.vendor_name || "").trim() || vendorParty?.name) ?? null,
          vendor_gstin: (String(form.vendor_gstin || "").trim().toUpperCase() || vendorParty?.gstin) ?? null,
          itc_eligible: Boolean(form.itc_eligible ?? true),
          staff_id: form.staff_id ?? null,
          ref_type: form.ref_type || null,
          ref_id: form.ref_type && form.ref_id ? Number(form.ref_id) : null,
          require_evidence: Boolean(form.require_evidence),
          auto_generate: Boolean(form.auto_generate),
          next_date: form.next_date,
          end_date: form.end_date ? String(form.end_date) : null,
          active: Boolean(form.active),
        };
        const res = isEdit
          ? await api.put(`/recurring-expenses/${form.id}`, { ...payload, version: versionOf(form) })
          : await api.post("/recurring-expenses", payload, { idempotencyKey });
        onDone();
        return res;
      }}
    >
      <FieldGroup title="What is paid" icon={IndianRupee}>
        <Field label="Category" required>
          <NativeSelect
            value={form.category_id ?? ""}
            onChange={(v) => set("category_id", v)}
            options={categories.map((c) => ({ value: String(c.id), label: c.name }))}
          />
        </Field>
        <Field label="Location">
          <LocationSelect value={form.location_id ?? null} onChange={(v) => set("location_id", v)} mine placeholder="Head office" />
        </Field>
        <Field label="Details" required className="sm:col-span-2">
          <Input autoFocus value={form.description ?? ""} onChange={(e) => set("description", e.target.value)} placeholder="Showroom rent" />
        </Field>
        <Field label="Amount before GST" required>
          <MoneyInput value={form.amount ?? ""} onChange={(v) => set("amount", v)} />
        </Field>
        <Field label="GST rate">
          <PercentInput max={40} value={form.tax_rate ?? "0"} onChange={(v) => set("tax_rate", v)} />
        </Field>
        <Field label="Mode" className="sm:col-span-2">
          <SegmentedControl
            value={form.method ?? "bank"}
            onChange={(v) => setForm({ ...form, method: v, account_id: "" })}
            options={[
              { value: "bank", label: "Bank transfer" },
              { value: "cash", label: "Cash" },
              { value: "upi", label: "UPI" },
              { value: "cheque", label: "Cheque" },
            ]}
          />
        </Field>
        <Field label="Paid from">
          <NativeSelect
            value={form.account_id ?? ""}
            onChange={(v) => set("account_id", v)}
            placeholder="Usual account for this mode"
            options={matchingAccounts.map((a) => ({ value: String(a.id), label: a.name }))}
          />
        </Field>
      </FieldGroup>

      <FieldGroup title="When" icon={CalendarClock}>
        <Field label="Day of the month" required hint="1 to 28">
          <NumberStepper min={1} max={28} value={form.day_of_month ?? "1"} onChange={(v) => set("day_of_month", v)} />
        </Field>
        <Field label="Next due date" required>
          <DateInput value={form.next_date ?? ""} onChange={(v) => set("next_date", v)} presets={["today", "+7", "+30"]} />
        </Field>
        <Field label="Last date" hint="Empty = no end">
          <DateInput value={form.end_date ?? ""} onChange={(v) => set("end_date", v)} presets={[]} />
        </Field>
        <div className="space-y-2 sm:col-span-2">
          <SwitchRow
            label="Make the draft by itself when it is due"
            hint="It waits for you to check it. It is never posted by itself."
            checked={Boolean(form.auto_generate)}
            onChange={(v) => set("auto_generate", v)}
          />
          <SwitchRow
            label="Bill photo needed before posting"
            hint="The draft cannot be posted until the bill is added"
            checked={Boolean(form.require_evidence)}
            onChange={(v) => set("require_evidence", v)}
          />
          {isEdit && <SwitchRow label="Active" checked={Boolean(form.active)} onChange={(v) => set("active", v)} />}
        </div>
      </FieldGroup>

      <FieldGroup title="More details" collapsible forceOpen={Boolean(form.ref_type)}
        summary={[form.vendor_name || vendorParty?.name, form.staff_id && "Staff", form.ref_type && refTypeLabel(form.ref_type), !(form.itc_eligible ?? true) && "No GST credit"].filter(Boolean).join(" · ") || "Supplier, staff and linked work"}>
        <Field label="Supplier">
          <PartyPicker
            role="supplier"
            value={vendorParty?.id ?? null}
            selectedLabel={vendorParty?.name}
            onChange={(p) => {
              setForm({
                ...form,
                vendor_party: p,
                ...(p ? { vendor_name: p.name, vendor_gstin: p.gstin || form.vendor_gstin || "" } : {}),
              });
            }}
          />
        </Field>
        <Field label="Name on the bill" hint="A landlord or shop that is not in your suppliers">
          <Input value={form.vendor_name ?? ""} onChange={(e) => set("vendor_name", e.target.value)} />
        </Field>
        <Field label="Supplier GSTIN" hint="Needed to take GST credit">
          <CodeInput
            kind="gstin"
            length={15}
            value={form.vendor_gstin ?? ""}
            onChange={(v) => set("vendor_gstin", v)}
            placeholder="15-digit GSTIN"
          />
        </Field>
        <Field label="Staff">
          <StaffSelect value={form.staff_id ?? null} onChange={(v) => set("staff_id", v)} placeholder="Not for one person" />
        </Field>
        <Field label="Linked work" className="sm:col-span-2">
          <NativeSelect
            value={form.ref_type ?? ""}
            onChange={(v) => setForm({ ...form, ref_type: v as ExpenseRefType | "", ref_id: null, ref_label: null })}
            placeholder="Not linked to any work"
            options={REF_TYPE_OPTIONS}
          />
        </Field>
        {form.ref_type && (
          <Field label={`${refTypeLabel(form.ref_type)} this expense is for`} required className="sm:col-span-2">
            <ExpenseRefPicker
              type={form.ref_type}
              value={form.ref_id ?? null}
              selectedLabel={form.ref_label}
              onChange={(hit) => setForm({ ...form, ref_id: hit?.id ?? null, ref_label: hit?.label ?? null })}
            />
          </Field>
        )}
        <div className="sm:col-span-2">
          <SwitchRow label="GST credit can be taken" checked={Boolean(form.itc_eligible ?? true)} onChange={(v) => set("itc_eligible", v)} />
        </div>
      </FieldGroup>
    </FormDialog>
  );
}
