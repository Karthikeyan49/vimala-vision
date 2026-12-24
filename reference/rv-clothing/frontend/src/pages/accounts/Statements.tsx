import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowDownToLine, ArrowUpFromLine, BookOpen, FileSpreadsheet, IndianRupee, MapPin, MessageSquare, Pencil, Phone, Printer, ReceiptText, Upload, Wallet } from "lucide-react";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { Screen, FigureRow } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { RecordDrawer, DrawerSection, Facts, MiniTable, Checks } from "@/components/erp/RecordDrawer";
import { NextStepBanner, type NextStep } from "@/components/erp/NextStepBanner";
import { Panel } from "@/components/erp/Panel";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { DateInput, DateRangeInput, MoneyInput, SegmentedControl } from "@/components/forms";
import { ListExport } from "@/components/raymond/ListExport";
import type { ExportSpec } from "@/lib/exportColumns";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, humanise, inr, monthStartIso, todayIso } from "@/lib/format";
import { plainNote } from "@/pages/accounts/words";
import { openPrintPreview } from "@/lib/printPreview";
import type { CountsSummary } from "@/types/common";
import { toast } from "sonner";
import { versionOf } from "@/lib/editVersion";

interface PartyBalanceRow {
  id: number;
  code: string;
  name: string;
  mobile: string | null;
  city: string | null;
  is_customer: boolean;
  is_supplier: boolean;
  is_school: boolean;
  is_institution: boolean;
  is_job_worker: boolean;
  opening_balance: number;
  opening_as_of: string | null;
  balance: number;
}

interface PartyBalanceSummary extends CountsSummary {
  receivable?: number;
  payable?: number;
  payable_abs?: number;
  fy_start_month?: number;
  fy_start?: string;
  balance_basis?: string;
}

export interface StatementLine {
  date: string;
  kind: string;
  doc_type: string;
  doc_id: number;
  doc_no: string;
  narration: string;
  debit: number;
  credit: number;
  balance: number;
}

export interface AgeingBuckets {
  b0_30: number;
  b31_60: number;
  b61_90: number;
  b90_plus: number;
  total: number;
  not_due: number;
}

export interface PartyStatementData {
  party: {
    id: number;
    code: string;
    name: string;
    is_supplier: boolean;
    is_customer: boolean;
    is_school: boolean;
    is_institution: boolean;
    is_job_worker: boolean;
    mobile: string | null;
    email: string | null;
    gstin: string | null;
    address: string | null;
    city: string | null;
    pin: string | null;
    credit_days: number;
    credit_limit: number | null;
    opening_balance: number;
    opening_as_of: string | null;
    state_code: string | null;
    msme_type: string | null;
    tds_section: string | null;
    tds_rate: number | null;
  };
  from: string;
  to: string;
  fy_start: string;
  opening: number;
  opening_as_of: string | null;
  lines: StatementLine[];
  total_debit: number;
  total_credit: number;
  closing: number;
  ageing: {
    receivable: AgeingBuckets;
    payable: AgeingBuckets;
    items: {
      side: "receivable" | "payable";
      kind: string;
      doc_type: string;
      doc_id: number;
      doc_no: string;
      date: string;
      due_date: string;
      open: number;
      days_overdue: number;
    }[];
  };
  unallocated: {
    receipts: number;
    payments: number;
    credit_notes: number;
    debit_notes?: number;
    items: {
      kind: string;
      doc_type: string;
      doc_id: number;
      doc_no: string;
      date: string;
      amount: number;
      open: number;
    }[];
  };
  business: {
    name: string;
    address: string;
    phone: string;
    gstin: string;
  };
}

interface OpeningPreviewRow {
  row: number;
  input: Record<string, unknown>;
  ok: boolean;
  errors: string[];
  party_id?: number;
  party_code?: string;
  party_name?: string;
  current?: number;
  amount?: number;
  as_of?: string | null;
}

interface OpeningPreviewResult {
  rows: OpeningPreviewRow[];
  ok: number;
  errors: number;
  receivable: number;
  payable: number;
}

function formatSignedBalance(val: number): { amount: number; drCr: "Dr" | "Cr" | "" } {
  const n = Number(val || 0);
  if (Math.abs(n) < 0.005) return { amount: 0, drCr: "" };
  return { amount: Math.abs(n), drCr: n >= 0 ? "Dr" : "Cr" };
}

function fyDates(offset = 0): { from: string; to: string } {
  const now = new Date();
  const y = (now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1) + offset;
  return { from: `${y}-04-01`, to: `${y + 1}-03-31` };
}

const EXPORT_SPEC: ExportSpec = {
  key: "party_balances",
  title: "Party Balances & Ledger Summary",
  columns: [
    { key: "code", label: "Code", value: (r) => (r as PartyBalanceRow).code },
    { key: "name", label: "Party Name", value: (r) => (r as PartyBalanceRow).name },
    { key: "city", label: "City", value: (r) => (r as PartyBalanceRow).city ?? "" },
    { key: "mobile", label: "Mobile", value: (r) => (r as PartyBalanceRow).mobile ?? "" },
    { key: "opening_balance", label: "Opening Balance (Signed ₹)", value: (r) => (r as PartyBalanceRow).opening_balance },
    { key: "opening_as_of", label: "Opening As Of", value: (r) => (r as PartyBalanceRow).opening_as_of ?? "" },
    { key: "balance", label: "Current Balance (Signed ₹)", value: (r) => (r as PartyBalanceRow).balance },
  ],
};

export default function Statements() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const roleParam = searchParams.get("role") || "all";
  const openParam = searchParams.get("only_open") || searchParams.get("open") || "";

  const list = useServerList<PartyBalanceRow, PartyBalanceSummary>(
    listFetcher<PartyBalanceRow, PartyBalanceSummary>("/statements/parties"),
    {
      defaultSort: "name",
      defaultDir: "asc",
      filterKeys: ["role", "only_open", "open"],
      defaultFilters: { role: roleParam, ...(openParam ? { only_open: openParam, open: openParam } : {}) },
      tabKeys: ["role"],
    },
  );

  const [importOpen, setImportOpen] = useState(false);

  useEffect(() => {
    const raw = searchParams.get("open") || searchParams.get("party_id");
    const hasRoleOrFilter = searchParams.has("role") || searchParams.has("only_open");
    const id = Number(raw);
    // Distinguish `?open=1` (boolean filter on statements list when combined with role) vs `?party_id=N` / direct `?open=N` record redirect.
    if (searchParams.get("party_id") && Number(searchParams.get("party_id")) > 0) {
      navigate(`/accounts/statements/${Number(searchParams.get("party_id"))}`, { replace: true });
      return;
    }
    if (id > 0 && !(raw === "1" && hasRoleOrFilter)) {
      navigate(`/accounts/statements/${id}`, { replace: true });
    }
  }, [searchParams, navigate]);

  const small = "block text-xs text-muted-foreground";
  const columns: Column<PartyBalanceRow>[] = [
    { key: "name", label: "Party", sortKey: "name", render: (r) => <><span className="font-medium">{r.name}</span><small className={small}>{r.code}</small></> },
    { key: "place", label: "Place", render: (r) => r.city || r.mobile ? <>{r.city || r.mobile}{r.city && r.mobile && <small className={small}>{r.mobile}</small>}</> : "—" },
    {
      key: "roles", label: "Type",
      render: (r) => [r.is_customer && "Customer", r.is_school && "School", r.is_institution && "Institution", r.is_supplier && "Supplier", r.is_job_worker && "Job worker"].filter(Boolean).join(", ") || "—",
    },
    {
      key: "opening_balance", label: "Opening", sortKey: "opening_balance", align: "right",
      render: (r) => {
        const op = formatSignedBalance(r.opening_balance);
        return op.amount > 0 ? <>{inr(op.amount)} {op.drCr}{r.opening_as_of && <small className={small}>{formatDate(r.opening_as_of)}</small>}</> : <span className="text-muted-foreground">—</span>;
      },
    },
    {
      key: "receivable", label: "They owe us", sortKey: "balance", align: "right",
      render: (r) => r.balance > 0.005 ? <strong className="text-success">{inr(r.balance)} Dr</strong> : <span className="text-muted-foreground">—</span>,
    },
    {
      key: "payable", label: "We owe them", sortKey: "balance", align: "right",
      render: (r) => r.balance < -0.005 ? <strong className="text-warning">{inr(Math.abs(r.balance))} Cr</strong> : <span className="text-muted-foreground">—</span>,
    },
  ];

  const receivableTotal = list.summary?.receivable ?? 0;
  const payableMagnitude = Math.abs(list.summary?.payable_abs ?? list.summary?.payable ?? 0);
  const onlyOpenActive = list.filters.only_open === "1" || list.filters.open === "1";

  return (
    <Screen
      code="AC-05"
      title="Party Statements & Ledger"
      subtitle="Who owes us and whom we owe" description="Open a customer, supplier or job worker to see every bill and payment, and how old the open bills are."
      actions={
        <>
          {can("accounts.manage") && (
            <Button variant="outline" onClick={() => setImportOpen(true)}>
              <Upload className="mr-1.5 h-4 w-4" /> Import opening balances
            </Button>
          )}
          <ListExport spec={EXPORT_SPEC} list={list} />
        </>
      }
    >
      <FigureRow
        items={[
          { label: "To collect", value: receivableTotal > 0 ? `${inr(receivableTotal)} Dr` : inr(0), tone: "good" },
          { label: "To pay", value: payableMagnitude > 0 ? `${inr(payableMagnitude)} Cr` : inr(0), tone: "warn" },
          { label: "How it is counted", value: "Net party ledger", sub: "open bills less advances" },
          { label: "Year starts", value: list.summary?.fy_start ? formatDate(list.summary.fy_start) : formatDate(fyDates(0).from) },
        ]}
      />

      <ListShell
        list={list}
        columns={columns}
        searchPlaceholder="Name, code or mobile…"
        rowHref={(r) => `/accounts/statements/${r.id}`}
        rowLabel={(r) => r.name}
        empty={onlyOpenActive ? "No party with a balance here" : "No parties found"}
        itemLabel="parties"
        mainFilter={
          <NativeSelect aria-label="Party type" value={list.filters.role || "all"} onChange={(v) => list.setFilter("role", v || "all")} options={[
            { value: "all", label: "All parties" }, { value: "customer", label: "Customers" }, { value: "school", label: "Schools" },
            { value: "supplier", label: "Suppliers" }, { value: "job_worker", label: "Job workers" }, { value: "vendor", label: "Suppliers and job workers" },
          ]} />
        }
        moreFilters={
          <NativeSelect aria-label="Balance" value={onlyOpenActive ? "1" : ""} onChange={(v) => list.setFilters({ ...list.filters, only_open: v, open: v })} placeholder="Any balance"
            options={[{ value: "1", label: "Only with a balance" }]} />
        }
      />

      {/* Import Opening Balances Dialog */}
      {importOpen && (
        <ImportOpeningBalancesDialog
          onClose={() => setImportOpen(false)}
          onImported={() => {
            setImportOpen(false);
            list.reload();
          }}
        />
      )}
    </Screen>
  );
}

export function PartyStatementDrawer({
  id,
  onClose,
  onChanged,
}: {
  id: number | null;
  onClose: () => void;
  onChanged?: () => void;
}) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [from, setFrom] = useState(() => fyDates(0).from);
  const [to, setTo] = useState(() => todayIso());
  const [statement, setStatement] = useState<PartyStatementData | null>(null);
  const [loadingStmt, setLoadingStmt] = useState(false);
  const [stmtError, setStmtError] = useState<string | null>(null);
  const [editOpeningOpen, setEditOpeningOpen] = useState(false);

  const loadStatement = useCallback(async (partyId: number, pFrom: string, pTo: string) => {
    setLoadingStmt(true);
    setStmtError(null);
    try {
      const res = await api.get<PartyStatementData>(`/parties/${partyId}/statement`, { from: pFrom, to: pTo });
      setStatement(res.data);
    } catch (e) {
      setStmtError(errorMessage(e));
    } finally {
      setLoadingStmt(false);
    }
  }, []);

  useEffect(() => {
    if (id) {
      void loadStatement(id, from, to);
    } else {
      setStatement(null);
    }
  }, [id, from, to, loadStatement]);

  const applyPreset = (preset: "month" | "this_fy" | "last_fy") => {
    if (preset === "month") {
      setFrom(monthStartIso());
      setTo(todayIso());
    } else if (preset === "this_fy") {
      const d = fyDates(0);
      setFrom(d.from);
      setTo(todayIso());
    } else {
      const d = fyDates(-1);
      setFrom(d.from);
      setTo(d.to);
    }
  };

  const downloadStatementCsv = () => {
    if (!statement) return;
    const op = formatSignedBalance(statement.opening);
    const cl = formatSignedBalance(statement.closing);
    const header = ["Date", "Type", "Document No", "Narration", "Debit (Rs)", "Credit (Rs)", "Running Balance (Rs)", "Dr/Cr"];
    const rows = [
      [statement.from, "opening", "OPENING", "Opening Balance", "", "", op.amount.toFixed(2), op.drCr],
      ...statement.lines.map((l) => {
        const b = formatSignedBalance(l.balance);
        return [
          l.date,
          l.doc_type,
          l.doc_no,
          `"${(l.narration || "").replace(/"/g, '""')}"`,
          l.debit ? l.debit.toFixed(2) : "",
          l.credit ? l.credit.toFixed(2) : "",
          b.amount.toFixed(2),
          b.drCr,
        ];
      }),
      [statement.to, "closing", "CLOSING", "Closing Balance", statement.total_debit.toFixed(2), statement.total_credit.toFixed(2), cl.amount.toFixed(2), cl.drCr],
    ];
    const csv = [header.join(","), ...rows.map((r) => r.join(","))].join("\r\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `statement-${statement.party.code}-${statement.from}-${statement.to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const shareWhatsApp = () => {
    if (!statement) return;
    const cl = formatSignedBalance(statement.closing);
    const phone = (statement.party.mobile ?? "").replace(/\D/g, "");
    const text = `Namaste ${statement.party.name}, your Statement of Account (${formatDate(statement.from)} to ${formatDate(statement.to)}) shows a closing balance of ${inr(cl.amount)} ${cl.drCr}.`;
    const waUrl = phone
      ? `https://wa.me/${phone.length === 10 ? "91" + phone : phone}?text=${encodeURIComponent(text)}`
      : `https://wa.me/?text=${encodeURIComponent(text)}`;
    window.open(waUrl, "_blank", "noopener,noreferrer");
  };

  const linePath = (l: StatementLine) => {
    if (l.doc_type === "invoice") return `/accounts/invoices/${l.doc_id}`;
    if (l.doc_type === "supplier_bill") return `/accounts/invoices/bills/${l.doc_id}`;
    if (l.doc_type === "debit_note" || l.doc_type === "debit_note_refund") return `/purchase/returns/debit-notes/${l.doc_id}`;
    if (l.doc_type === "payment") return `/accounts/payments/${l.doc_id}`;
    return null;
  };

  const closingFmt = statement ? formatSignedBalance(statement.closing) : null;
  const openingFmt = statement ? formatSignedBalance(statement.opening) : null;

  const free = statement?.unallocated;
  const freeText = free ? [
    free.receipts > 0 ? `Received ${inr(free.receipts)}` : null,
    free.payments > 0 ? `Paid ${inr(free.payments)}` : null,
    free.credit_notes > 0 ? `Credit notes ${inr(free.credit_notes)}` : null,
    (free.debit_notes ?? 0) > 0 ? `Supplier debit notes ${inr(free.debit_notes ?? 0)}` : null,
  ].filter(Boolean).join(" · ") : "";
  const step: NextStep | null = !statement || !closingFmt ? null
    : freeText ? { title: "Some money is not set against a bill", detail: `${freeText}, on ${formatDate(statement.to)}`, action: "allocate" }
      : closingFmt.drCr === "Dr" ? { title: `${inr(closingFmt.amount)} to collect`, detail: "Record the payment when it comes.", action: "in" }
        : closingFmt.drCr === "Cr" ? { title: `${inr(closingFmt.amount)} to pay`, detail: "Record the payment when you pay.", action: "out" }
          : { title: "Nothing is owed", detail: "The balance is zero.", action: null, done: true };
  const goPay = (direction: "in" | "out") => statement && navigate(`/accounts/payments/new?direction=${direction}`, { state: { party: { id: statement.party.id, name: statement.party.name } } });

  return (
    <RecordDrawer
      open={id !== null}
      onOpenChange={(o) => !o && onClose()}
      wide
      loading={loadingStmt}
      error={stmtError}
      title={statement?.party.name ?? "Party statement"}
      subtitle={statement?.party.code}
      eyebrow="Party statement"
      icon={BookOpen}
      facts={statement ? [
        { icon: ReceiptText, label: "GSTIN", value: statement.party.gstin || "Not registered" },
        ...(statement.party.city ? [{ icon: MapPin, label: "City", value: statement.party.city }] : []),
        ...(statement.party.mobile ? [{ icon: Phone, label: "Mobile", value: statement.party.mobile }] : []),
      ] : undefined}
      figures={statement && openingFmt && closingFmt ? [
        { label: "Opening", value: `${inr(openingFmt.amount)} ${openingFmt.drCr}`.trim(), sub: statement.opening_as_of && statement.opening_as_of > statement.to ? `entered from ${formatDate(statement.opening_as_of)}` : formatDate(statement.from), icon: Wallet },
        { label: "Debit", value: inr(statement.total_debit), sub: "in these dates", icon: ArrowUpFromLine },
        { label: "Credit", value: inr(statement.total_credit), sub: "in these dates", icon: ArrowDownToLine },
        { label: "Closing", value: `${inr(closingFmt.amount)} ${closingFmt.drCr}`.trim(), sub: closingFmt.drCr === "Dr" ? "they owe us" : closingFmt.drCr === "Cr" ? "we owe them" : "nothing owed", icon: IndianRupee, tone: closingFmt.amount > 0 ? "warn" : "default" },
      ] : undefined}
      next={step ? <NextStepBanner step={step} action={
        step.action === "allocate" ? <Button onClick={() => navigate("/accounts/payments?tab=on_account")}>Set against bills</Button>
          : step.action && can("payments.record") ? <Button onClick={() => goPay(step.action === "in" ? "in" : "out")}>{step.action === "in" ? "Receive payment" : "Pay supplier"}</Button>
            : undefined
      } /> : undefined}
      side={statement ? (
        <Panel title="Open bills" subtitle={`On ${formatDate(statement.to)}`}>
          <Facts cols={2} items={[
            ["Invoices to collect", statement.ageing.receivable.total > 0 ? `${inr(statement.ageing.receivable.total)} Dr` : inr(0)],
            ["Bills to pay", statement.ageing.payable.total > 0 ? `${inr(statement.ageing.payable.total)} Cr` : inr(0)],
            ["Received or credit notes, not used", inr((statement.unallocated.receipts || 0) + (statement.unallocated.credit_notes || 0))],
            ["Paid or debit notes, not used", inr((statement.unallocated.payments || 0) + (statement.unallocated.debit_notes || 0))],
          ]} />
        </Panel>
      ) : undefined}
      actions={
        statement && (
          <>
            <Button
              size="sm"
              variant="outline"
              onClick={() => openPrintPreview(`/print/statements/${statement.party.id}?from=${from}&to=${to}`, `Statement · ${statement.party.name}`)}
            >
              <Printer className="mr-1.5 h-3.5 w-3.5" /> Print
            </Button>
            <Button size="sm" variant="outline" onClick={downloadStatementCsv}>
              <FileSpreadsheet className="mr-1.5 h-3.5 w-3.5" /> Download CSV
            </Button>
            <Button size="sm" variant="outline" onClick={shareWhatsApp}>
              <MessageSquare className="mr-1.5 h-3.5 w-3.5" /> WhatsApp
            </Button>
            {can("accounts.manage") && (
              <Button size="sm" variant="outline" onClick={() => setEditOpeningOpen(true)}>
                <Pencil className="mr-1.5 h-3.5 w-3.5" /> Set opening balance
              </Button>
            )}
          </>
        )
      }
    >
      {statement && openingFmt && closingFmt && (
        <>
          <div className="flex flex-wrap items-end justify-between gap-3 rounded-xl border bg-card p-3 shadow-sm">
            <DateRangeInput
              from={from}
              to={to}
              onChange={(f, t) => {
                setFrom(f);
                setTo(t);
              }}
              presets={[]}
            />
            <div className="flex flex-wrap gap-1.5">
              <Button size="sm" variant="outline" onClick={() => applyPreset("month")}>This month</Button>
              <Button size="sm" variant="outline" onClick={() => applyPreset("this_fy")}>This year</Button>
              <Button size="sm" variant="outline" onClick={() => applyPreset("last_fy")}>Last year</Button>
            </div>
          </div>

          <DrawerSection title="How old the open bills are">
            <MiniTable
              rows={[
                ...(statement.ageing.receivable.total > 0 ? [{ name: "To collect", b: statement.ageing.receivable }] : []),
                ...(statement.ageing.payable.total > 0 ? [{ name: "To pay", b: statement.ageing.payable }] : []),
              ]}
              empty={`No open invoice or bill on ${formatDate(statement.to)}`}
              columns={[
                { label: "", render: (r) => <span className="font-medium">{r.name}</span> },
                { label: "0–30 days", align: "right", render: (r) => inr(r.b.b0_30) },
                { label: "31–60 days", align: "right", render: (r) => inr(r.b.b31_60) },
                { label: "61–90 days", align: "right", render: (r) => <span className={r.b.b61_90 > 0 ? "text-warning" : undefined}>{inr(r.b.b61_90)}</span> },
                { label: "Over 90 days", align: "right", render: (r) => <span className={r.b.b90_plus > 0 ? "font-semibold text-destructive" : undefined}>{inr(r.b.b90_plus)}</span> },
              ]}
            />
          </DrawerSection>

          <DrawerSection title={`Entries (${statement.lines.length})`}>
            <MiniTable
              rows={statement.lines}
              empty="No entries in these dates"
              columns={[
                { label: "Date", render: (l) => <span className="whitespace-nowrap">{formatDate(l.date)}</span> },
                {
                  label: "Document",
                  render: (l) => {
                    const to = linePath(l);
                    return (
                      <div>
                        {to ? (
                          <Link to={to} className="font-semibold text-primary hover:underline">
                            {l.doc_no}
                          </Link>
                        ) : (
                          <strong>{l.doc_no}</strong>
                        )}
                        <small className="block text-xs text-muted-foreground">{humanise(l.kind).replace(/vendor/i, "Supplier").replace(/\bDN\b/i, "debit note")}</small>
                      </div>
                    );
                  },
                },
                { label: "Details", render: (l) => <span className="break-words">{plainNote(l.narration)}</span> },
                { label: "Debit", align: "right", render: (l) => (l.debit > 0 ? inr(l.debit) : "—") },
                { label: "Credit", align: "right", render: (l) => (l.credit > 0 ? inr(l.credit) : "—") },
                {
                  label: "Balance",
                  align: "right",
                  render: (l) => {
                    const b = formatSignedBalance(l.balance);
                    return (
                      <span className="font-medium">
                        {inr(b.amount)} <span className="text-xs text-muted-foreground">{b.drCr}</span>
                      </span>
                    );
                  },
                },
              ]}
            />
          </DrawerSection>
        </>
      )}
      {editOpeningOpen && statement && (
        <SetOpeningBalanceDialog
          party={statement.party}
          onClose={() => setEditOpeningOpen(false)}
          onSaved={() => {
            setEditOpeningOpen(false);
            if (id) void loadStatement(id, from, to);
            onChanged?.();
          }}
        />
      )}
    </RecordDrawer>
  );
}

function SetOpeningBalanceDialog({
  party,
  onClose,
  onSaved,
}: {
  party: PartyStatementData["party"];
  onClose: () => void;
  onSaved: () => void;
}) {
  const initial = formatSignedBalance(party.opening_balance);
  const [amount, setAmount] = useState(String(initial.amount || 0));
  const [type, setType] = useState<"dr" | "cr">(
    initial.drCr === "Cr" ? "cr" : initial.drCr === "Dr" ? "dr" : party.is_supplier && !party.is_customer ? "cr" : "dr",
  );
  const [date, setDate] = useState(party.opening_as_of || fyDates(0).from);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Opening balance · ${party.name}`} confirmSubmit={{ title: `Change the opening balance of ${party.name}?`, body: "The balance on the statement changes too.", confirmLabel: "Save opening balance" }}
      description="Dr means they owe us. Cr means we owe them."
      size="sm"
      submitLabel="Save opening balance"
      successMessage="Opening balance updated"
      onSubmit={async () => {
        const num = Math.abs(Number(amount || 0));
        const signed = type === "cr" ? -num : num;
        const res = await api.put(`/parties/${party.id}/opening-balance`, {
          version: versionOf(party),
          amount: signed,
          as_of: date || null,
        });
        onSaved();
        return res;
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Amount" required>
          <MoneyInput autoFocus value={amount} onChange={setAmount} />
        </Field>
        <Field label="On date">
          <DateInput value={date} onChange={setDate} presets={["today"]} />
        </Field>
        <Field label="Who owes" required className="sm:col-span-2">
          <SegmentedControl
            value={type}
            onChange={(v) => setType(v as "dr" | "cr")}
            options={[
              { value: "dr", label: "They owe us (Dr)" },
              { value: "cr", label: "We owe them (Cr)" },
            ]}
          />
        </Field>
      </div>
    </FormDialog>
  );
}

function splitCsvLine(line: string): string[] {
  const cols: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      cols.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return cols;
}

// eslint-disable-next-line react-refresh/only-export-components
export function parseCsvRows(csv: string): { party: string; amount: string; dr_cr: string; as_of: string }[] {
  const lines = csv
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const out: { party: string; amount: string; dr_cr: string; as_of: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    if (i === 0 && /party|code|name/i.test(cols[0] || "")) continue;
    out.push({
      party: cols[0] ?? "",
      amount: cols[1] ?? "0",
      dr_cr: cols[2] ?? "Dr",
      as_of: cols[3] ?? "",
    });
  }
  return out;
}

function ImportOpeningBalancesDialog({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: () => void;
}) {
  const [csv, setCsv] = useState("party,amount,dr_cr,as_of\n");
  const [preview, setPreview] = useState<OpeningPreviewResult | null>(null);
  const [checking, setChecking] = useState(false);

  const runPreview = async () => {
    const rows = parseCsvRows(csv);
    if (rows.length === 0) {
      toast.error("Add at least one row under the first line");
      return;
    }
    setChecking(true);
    try {
      const res = await api.post<OpeningPreviewResult>("/opening-balances/preview", { rows });
      setPreview(res.data);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setChecking(false);
    }
  };

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Import opening balances" confirmSubmit={{ title: "Import these opening balances?", body: "They are saved on the parties in the list.", confirmLabel: `Import ${preview?.ok ?? 0} balances` }}
      description={
        <>
          Paste rows in this order: <code className="font-mono">party,amount,dr_cr,as_of</code> (party is the code or the exact name).
        </>
      }
      size="lg"
      submitLabel={`Import ${preview?.ok ?? 0} balances`}
      disabled={checking || !preview || preview.errors > 0 || preview.ok === 0}
      successMessage={(r) => {
        const d = (r as { data?: { imported?: number; updated?: number } } | null)?.data;
        return `Imported ${d?.imported ?? d?.updated ?? preview?.ok ?? 0} opening balances`;
      }}
      onSubmit={async ({ idempotencyKey }) => {
        const rows = parseCsvRows(csv);
        const res = await api.post<{ imported?: number; updated?: number }>("/opening-balances/import", { rows }, { idempotencyKey });
        onImported();
        return res;
      }}
    >
      <div className="space-y-4">
        <Checks
          items={[
            "The party must already be in Contacts.",
            "Write Dr when they owe us, Cr when we owe them.",
            "Check the rows first. Nothing is saved until you import.",
          ]}
        />
        <Field label="Rows">
          <Textarea
            autoFocus
            rows={6}
            className="font-mono text-xs"
            value={csv}
            onChange={(e) => {
              setCsv(e.target.value);
              setPreview(null);
            }}
          />
        </Field>
        <div className="flex justify-end">
          <Button type="button" variant="outline" size="sm" onClick={runPreview} disabled={checking || !csv.trim()}>
            {checking ? "Checking…" : "Check rows"}
          </Button>
        </div>
        {preview && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-xs">
              <span>
                Right: <strong className="text-success">{preview.ok}</strong> · Wrong:{" "}
                <strong className={preview.errors > 0 ? "text-destructive" : ""}>{preview.errors}</strong>
              </span>
              <span>
                They owe us: <strong>{inr(preview.receivable)}</strong> · We owe them: <strong>{inr(preview.payable)}</strong>
              </span>
            </div>
            <MiniTable
              rows={preview.rows}
              columns={[
                { label: "Row", render: (r) => r.row },
                { label: "Code", render: (r) => <span className="font-mono text-xs">{r.party_code || String(r.input.party ?? "—")}</span> },
                { label: "Party", render: (r) => r.party_name || "—" },
                {
                  label: "Amount",
                  align: "right",
                  render: (r) => {
                    const f = formatSignedBalance(r.amount ?? 0);
                    return `${inr(f.amount)} ${f.drCr}`;
                  },
                },
                { label: "On date", render: (r) => (r.as_of ? formatDate(r.as_of) : "—") },
                {
                  label: "Status",
                  render: (r) =>
                    !r.ok ? (
                      <span className="text-xs text-destructive">{r.errors.join("; ")}</span>
                    ) : (
                      <Badge variant="outline" className="text-xs text-success">Right</Badge>
                    ),
                },
              ]}
            />
          </div>
        )}
      </div>
    </FormDialog>
  );
}
