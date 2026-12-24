import { useCallback, useEffect, useState } from "react";
import { useDiscardConfirm, useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeftRight, Ban, CheckCircle2, IndianRupee, Landmark, Pencil, Plus, Receipt, RefreshCw, RotateCcw, Save } from "lucide-react";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { StatusBadge } from "@/components/StatusBadge";
import { Screen, TabbedList, FigureRow } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { ReasonDialog } from "@/components/erp/ReasonDialog";
import { MiniTable } from "@/components/erp/RecordDrawer";
import { FormSummary } from "@/components/erp/FormSections";
import { Panel } from "@/components/erp/Panel";
import { LocationSelect } from "@/components/erp/Pickers";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { ChoiceChips, CodeInput, DateInput, DateRangeInput, FieldGroup, MoneyInput, MonthInput, SwitchRow } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { askReason } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, inr, monthStartIso, todayIso } from "@/lib/format";
import { cn } from "@/lib/utils";
import { modeWord } from "@/pages/accounts/words";
import type { CountsSummary } from "@/types/common";
import { toast } from "sonner";
import { versionOf } from "@/lib/editVersion";

type CashBankTab = "book" | "day_book" | "contra" | "cheques" | "reconciliation";

export interface MoneyAccount {
  id: number;
  code: string;
  name: string;
  type: "cash" | "bank" | "upi" | "card";
  location_id: number | null;
  location_name: string | null;
  bank_name: string | null;
  account_no: string | null;
  ifsc: string | null;
  opening_balance: number;
  opening_date: string | null;
  is_active: boolean;
  balance: number;
  version?: number;
}

interface BookLine {
  mv_date: string;
  mv_at: string;
  account_id: number;
  location_id: number | null;
  method: string;
  direction: "in" | "out";
  amount: number;
  doc_type: string;
  doc_id: number;
  doc_no: string;
  party_name: string | null;
  narration: string;
  link: string | null;
  bank_date: string | null;
  balance: number;
}

interface MoneyBookData {
  account: MoneyAccount;
  from: string;
  to: string;
  opening: number;
  lines: BookLine[];
  total_in: number;
  total_out: number;
  closing: number;
}

interface DayBookData {
  date: string;
  documents: {
    kind: string;
    doc_type: string;
    doc_id: number;
    doc_no: string;
    party_name: string | null;
    amount: number;
    effect: "debit" | "credit";
    link: string;
  }[];
  money: (BookLine & { account_name: string })[];
  totals: { money_in: number; money_out: number; net: number };
}

interface ContraRow {
  id: number;
  contra_no: string;
  contra_date: string;
  from_account_id: number;
  from_name: string;
  to_account_id: number;
  to_name: string;
  amount: number;
  reference: string | null;
  notes: string | null;
  status: string;
  created_by_name: string | null;
}

interface ChequeRow {
  id: number;
  direction: "in" | "out";
  cheque_no: string;
  bank_name: string | null;
  cheque_date: string;
  amount: number;
  party_id: number;
  party_name: string;
  payment_id: number;
  payment_no: string | null;
  payment_date?: string | null;
  account_id: number | null;
  account_name: string | null;
  status: string;
  deposited_on: string | null;
  cleared_on: string | null;
  bounced_on: string | null;
  bounce_reason: string | null;
  bounce_charges: number;
  bounce_note_id: number | null;
  bounce_note_no: string | null;
  bank_charge_expense_id?: number | null;
  bank_charge_exp_no?: string | null;
}

interface ChequeSummary extends CountsSummary {
  in_open?: number;
  out_open?: number;
  post_dated?: number;
}

interface ReconciliationLine {
  doc_type: string;
  doc_id: number;
  doc_no: string;
  date: string;
  party_name: string | null;
  narration: string;
  method: string;
  direction: "in" | "out";
  amount: number;
  bank_date: string | null;
  cleared: boolean;
  cheque_id?: number | null;
  cheque_date?: string | null;
  cheque_status?: string | null;
}

interface ReconciliationCheckpoint {
  id: number;
  account_id?: number;
  month: string;
  statement_date: string;
  statement_balance: number;
  book_balance: number;
  adjusted_bank_balance: number;
  discrepancy: number;
  notes: string | null;
  reconciled_at: string;
  reconciled_by_name: string | null;
}

interface ReconciliationData {
  account: { id: number; name: string; type: string };
  month: string;
  from: string;
  to: string;
  book_balance: number;
  uncleared_in: number;
  uncleared_out: number;
  bank_balance: number;
  expected_bank_balance?: number;
  statement_balance?: number | null;
  discrepancy?: number | null;
  checkpoint?: ReconciliationCheckpoint | null;
  checkpoints?: ReconciliationCheckpoint[];
  lines: ReconciliationLine[];
}

function savedStatement(recon: ReconciliationData | null) {
  return {
    balance: recon?.statement_balance != null ? String(recon.statement_balance) : "",
    date: recon?.checkpoint?.statement_date || recon?.to || "",
    notes: recon?.checkpoint?.notes || "",
  };
}

/** Who the money was with, and what it was for in small text under it. Long text takes a second line. */
function PartyNarration({ party, narration }: { party?: string | null; narration?: string | null }) {
  return (
    <div className="whitespace-normal">
      {party && <div>{party}</div>}
      {narration && <div className={cn(party && "text-xs text-muted-foreground")}>{narration}</div>}
      {!party && !narration && "—"}
    </div>
  );
}

export default function CashBank() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = (searchParams.get("tab") as CashBankTab) || "book";
  const [tab, setTab] = useState<CashBankTab>(
    ["book", "day_book", "contra", "cheques", "reconciliation"].includes(tabParam) ? tabParam : "book",
  );

  const [accounts, setAccounts] = useState<MoneyAccount[]>([]);
  const [selectedAccountId, setSelectedAccountId] = useState<number | null>(() => {
    const raw = searchParams.get("account_id") || (tabParam === "book" ? searchParams.get("open") : null);
    return raw ? Number(raw) : null;
  });
  const [bookFrom, setBookFrom] = useState(() => monthStartIso());
  const [bookTo, setBookTo] = useState(() => todayIso());
  const [book, setBook] = useState<MoneyBookData | null>(null);
  const [loadingBook, setLoadingBook] = useState(false);

  const [dayDate, setDayDate] = useState(() => todayIso());
  const [dayBook, setDayBook] = useState<DayBookData | null>(null);
  const [loadingDay, setLoadingDay] = useState(false);

  const [reconAccountId, setReconAccountId] = useState<number | null>(null);
  const [reconMonth, setReconMonth] = useState(() => todayIso().slice(0, 7));
  const [recon, setRecon] = useState<ReconciliationData | null>(null);
  const [reconEdits, setReconEdits] = useState<Record<string, string>>({});
  const [statementDate, setStatementDate] = useState("");
  const [statementBalance, setStatementBalance] = useState("");
  const [statementNotes, setStatementNotes] = useState("");
  const { balance: savedStmtBal, date: savedStmtDate, notes: savedStmtNotes } = savedStatement(recon);
  const reconDirty =
    !!recon &&
    (recon.lines.some((line) => (reconEdits[`${line.doc_type}:${line.doc_id}`] ?? "") !== (line.bank_date || "")) ||
      statementBalance !== savedStmtBal ||
      (statementBalance !== "" && (statementDate !== savedStmtDate || statementNotes !== savedStmtNotes)));
  const { markClean: cleanRecon } = useUnsavedChanges(reconDirty, "bank-reconciliation", () => {
    setReconEdits(Object.fromEntries((recon?.lines ?? []).map((line) => [`${line.doc_type}:${line.doc_id}`, line.bank_date || ""])));
    setStatementBalance(savedStmtBal);
    setStatementDate(savedStmtDate);
    setStatementNotes(savedStmtNotes);
  });
  const confirmDiscard = useDiscardConfirm();
  const [loadingRecon, setLoadingRecon] = useState(false);
  const [savingRecon, setSavingRecon] = useState(false);
  const [feeOpen, setFeeOpen] = useState(false);

  const [bounceCheque, setBounceCheque] = useState<ChequeRow | null>(null);
  const [transitionCheque, setTransitionCheque] = useState<{ cheque: ChequeRow; action: "deposit" | "clear" } | null>(null);
  const [unclearCheque, setUnclearCheque] = useState<ChequeRow | null>(null);

  const contraList = useServerList<ContraRow>(listFetcher<ContraRow>("/contra"), {
    defaultSort: "date",
    defaultDir: "desc",
    filterKeys: ["status", "from", "to"],
  });

  const chequeList = useServerList<ChequeRow, ChequeSummary>(listFetcher<ChequeRow, ChequeSummary>("/cheques"), {
    defaultSort: "date",
    defaultDir: "desc",
    filterKeys: ["status", "direction", "post_dated"],
    defaultFilters: { status: "open" },
  });

  const loadAccounts = useCallback(async () => {
    try {
      const res = await api.get<MoneyAccount[]>("/money-accounts");
      const rows = res.data ?? [];
      setAccounts(rows);
      if (rows.length > 0) {
        setSelectedAccountId((prev) => prev ?? rows[0].id);
        const firstBank = rows.find((a) => a.type !== "cash" && a.is_active);
        if (firstBank) setReconAccountId((prev) => prev ?? firstBank.id);
      }
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  useEffect(() => {
    const raw = searchParams.get("account_id") || ((searchParams.get("tab") || "book") === "book" ? searchParams.get("open") : null);
    if (raw && Number(raw) > 0) setSelectedAccountId(Number(raw));
  }, [searchParams]);

  const loadBook = useCallback(async () => {
    if (!selectedAccountId) return;
    setLoadingBook(true);
    try {
      const res = await api.get<MoneyBookData>("/money-book", { account_id: selectedAccountId, from: bookFrom, to: bookTo });
      setBook(res.data);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoadingBook(false);
    }
  }, [selectedAccountId, bookFrom, bookTo]);

  useEffect(() => {
    if (tab === "book" && selectedAccountId) void loadBook();
  }, [tab, selectedAccountId, loadBook]);

  const loadDayBook = useCallback(async () => {
    setLoadingDay(true);
    try {
      const res = await api.get<DayBookData>("/day-book", { date: dayDate });
      setDayBook(res.data);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoadingDay(false);
    }
  }, [dayDate]);

  useEffect(() => {
    if (tab === "day_book") void loadDayBook();
  }, [tab, loadDayBook]);

  const loadRecon = useCallback(async (prior: ReconciliationData | null = null) => {
    if (!reconAccountId) return;
    setLoadingRecon(true);
    try {
      const res = await api.get<ReconciliationData>("/bank-reconciliation", {
        account_id: reconAccountId,
        month: reconMonth,
      });
      setRecon(res.data);
      const oldDates = new Map(prior?.lines.map((l) => [`${l.doc_type}:${l.doc_id}`, l.bank_date || ""]));
      setReconEdits((edits) => Object.fromEntries(res.data.lines.map((l) => {
        const key = `${l.doc_type}:${l.doc_id}`;
        const edited = oldDates.has(key) && edits[key] !== undefined && edits[key] !== oldDates.get(key);
        return [key, edited ? edits[key] : l.bank_date || ""];
      })));
      const before = savedStatement(prior);
      const after = savedStatement(res.data);
      setStatementDate((v) => prior && v !== before.date ? v : after.date);
      setStatementBalance((v) => prior && v !== before.balance ? v : after.balance);
      setStatementNotes((v) => prior && v !== before.notes ? v : after.notes);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoadingRecon(false);
    }
  }, [reconAccountId, reconMonth]);

  useEffect(() => {
    if (tab === "reconciliation" && reconAccountId) void loadRecon();
  }, [tab, reconAccountId, loadRecon]);

  const saveReconciliation = async () => {
    if (!recon || !reconAccountId) return;
    setSavingRecon(true);
    try {
      const lines = recon.lines.map((l) => {
        const val = reconEdits[`${l.doc_type}:${l.doc_id}`] ?? "";
        return {
          doc_type: l.doc_type,
          doc_id: l.doc_id,
          bank_date: val ? val : null,
        };
      });
      const hasStmtBal = statementBalance.trim() !== "" && !Number.isNaN(Number(statementBalance));
      await api.post("/bank-reconciliation", {
        account_id: reconAccountId,
        month: reconMonth,
        ...(hasStmtBal
          ? {
              statement_date: statementDate || recon.to,
              statement_balance: Number(statementBalance),
              notes: statementNotes.trim() || undefined,
            }
          : {}),
        lines,
      });
      cleanRecon();
      setRecon({ ...recon, lines: recon.lines.map((line) => ({ ...line, bank_date: reconEdits[`${line.doc_type}:${line.doc_id}`] || null })) });
      toast.success("Bank dates saved");
      void loadRecon();
      void loadAccounts();
      chequeList.reload();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSavingRecon(false);
    }
  };

  const cancelContra = async (id: number) => {
    const reason = await askReason({ title: "Cancel this transfer?", label: "Why cancel it?", submit: "Cancel transfer", destructive: true });
    if (!reason) return;
    try {
      await api.post(`/contra/${id}/cancel`, { reason });
      toast.success("Transfer cancelled");
      contraList.reload();
      void loadAccounts();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const chequeAction = async (c: ChequeRow, action: "deposit" | "clear" | "cancel") => {
    if (action === "deposit" || action === "clear") {
      setTransitionCheque({ cheque: c, action });
      return;
    }
    try {
      const reason = await askReason({ title: `Cancel cheque ${c.cheque_no}?`, label: "Why cancel it?", submit: "Cancel cheque", destructive: true });
      if (!reason) return;
      await api.post(`/cheques/${c.id}/cancel`, { reason });
      toast.success("Cheque cancelled");
      chequeList.reload();
      void loadAccounts();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const totalCash = accounts.filter((a) => a.is_active && a.type === "cash").reduce((s, a) => s + a.balance, 0);
  const totalBank = accounts.filter((a) => a.is_active && a.type !== "cash").reduce((s, a) => s + a.balance, 0);

  const selectedAccount = accounts.find((a) => a.id === selectedAccountId) ?? null;
  const typeWord = { cash: "Cash", bank: "Bank", upi: "UPI", card: "Card" } as const;

  const small = "block text-xs text-muted-foreground";
  const contraColumns: Column<ContraRow>[] = [
    { key: "no", label: "Transfer", sortKey: "no", render: (r) => <><strong>{r.contra_no}</strong>{r.reference && <small className={small}>{r.reference}</small>}</> },
    { key: "date", label: "Date", sortKey: "date", render: (r) => formatDate(r.contra_date) },
    { key: "from", label: "From", render: (r) => <span className="font-medium">{r.from_name}</span> },
    { key: "to", label: "To", render: (r) => <span className="font-medium">{r.to_name}</span> },
    { key: "ref", minor: true, label: "Note", render: (r) => r.notes || "—" },
    { key: "amount", label: "Amount", sortKey: "amount", align: "right", render: (r) => <strong>{inr(r.amount)}</strong> },
    { key: "status", label: "Status", render: (r) => <StatusBadge value={r.status} /> },
  ];

  const chequeColumns: Column<ChequeRow>[] = [
    { key: "no", label: "Cheque", sortKey: "no", render: (r) => <><strong>{r.cheque_no}</strong><small className={small}>{r.direction === "in" ? "Received" : "Issued"}</small></> },
    { key: "date", label: "Cheque date", sortKey: "date", render: (r) => formatDate(r.cheque_date) },
    { key: "party", label: "Party", sortKey: "party", render: (r) => <><span className="font-medium">{r.party_name}</span>{r.payment_no && <small className={small}>{r.payment_no}</small>}</> },
    { key: "bank", label: "Bank", render: (r) => <>{r.bank_name || r.account_name || "—"}{r.bank_name && r.account_name && <small className={small}>{r.account_name}</small>}</> },
    { key: "amount", label: "Amount", sortKey: "amount", align: "right", render: (r) => <strong>{inr(r.amount)}</strong> },
    {
      key: "status", label: "Status",
      render: (r) => {
        const steps = [
          r.deposited_on ? `Deposited ${formatDate(r.deposited_on)}` : null,
          r.cleared_on ? `Cleared ${formatDate(r.cleared_on)}` : null,
          r.bounced_on ? `Bounced ${formatDate(r.bounced_on)}` : null,
          r.bounce_note_no ? `Debit note ${r.bounce_note_no}` : null,
          r.bank_charge_exp_no ? `Fee ${r.bank_charge_exp_no}` : null,
        ].filter(Boolean).join(" · ");
        return <><StatusBadge value={r.status} />{steps && <small className={small}>{steps}</small>}</>;
      },
    },
  ];

  const chequeActions = (r: ChequeRow) =>
    can("banking.manage") && ["received", "deposited", "issued", "cleared"].includes(r.status) ? (
      <>
        {r.direction === "in" && r.status === "received" && (
          <DropdownMenuItem onSelect={() => void chequeAction(r, "deposit")}><Landmark className="h-4 w-4" /> Deposit</DropdownMenuItem>
        )}
        {["received", "deposited", "issued"].includes(r.status) && (
          <DropdownMenuItem onSelect={() => void chequeAction(r, "clear")}><CheckCircle2 className="h-4 w-4" /> Mark cleared</DropdownMenuItem>
        )}
        {r.status === "cleared" && (
          <DropdownMenuItem onSelect={() => setUnclearCheque(r)}><RotateCcw className="h-4 w-4" /> Undo clearing</DropdownMenuItem>
        )}
        {r.direction === "in" && ["received", "deposited"].includes(r.status) && (
          <DropdownMenuItem className="text-destructive" onSelect={() => setBounceCheque(r)}><Ban className="h-4 w-4" /> Bounced</DropdownMenuItem>
        )}
        {["received", "issued"].includes(r.status) && (
          <DropdownMenuItem className="text-destructive" onSelect={() => void chequeAction(r, "cancel")}><Ban className="h-4 w-4" /> Cancel cheque</DropdownMenuItem>
        )}
      </>
    ) : null;

  return (
    <Screen
      code="AC-07"
      title="Cash & Bank Books"
      subtitle="Money in hand and in the bank" description="See each account's book, the day's entries, transfers and cheques, and match the book with the bank statement."
      actions={
        <>
          {can("banking.manage") && (
            <>
              <Button variant="outline" onClick={() => navigate("/accounts/cash-bank/contra/new")}>
                <ArrowLeftRight className="mr-1.5 h-4 w-4" /> Transfer money
              </Button>
              <Button onClick={() => navigate("/accounts/cash-bank/accounts/new")}>
                <Plus className="mr-1.5 h-4 w-4" /> New money account
              </Button>
            </>
          )}
        </>
      }
    >
      <FigureRow
        items={[
          { label: "Cash in hand", value: inr(totalCash), tone: totalCash < 0 ? "warn" : "good" },
          { label: "Bank and UPI", value: inr(totalBank), tone: totalBank < 0 ? "warn" : "good" },
          { label: "Together", value: inr(totalCash + totalBank), tone: "default" },
          { label: "Active accounts", value: accounts.filter((a) => a.is_active).length },
        ]}
      />

      <TabbedList>
        <ListTabs
          ariaLabel="View"
          value={tab}
          onValueChange={(v) => {
            confirmDiscard(() => { setTab(v as CashBankTab); setSearchParams({ tab: v }, { replace: true }); });
          }}
          tabs={[
            { value: "book", label: "Account book" },
            { value: "day_book", label: "Day book" },
            { value: "contra", label: "Transfers" },
            { value: "cheques", label: "Cheques" },
            { value: "reconciliation", label: "Match with bank" },
          ]}
        />

        {tab === "book" && (
          <div data-list-card="" className="space-y-4 rounded-xl border bg-card p-4 shadow-sm">
            <div className="flex flex-wrap items-center gap-2 border-b pb-3">
              <NativeSelect
                aria-label="Money account"
                value={selectedAccountId ? String(selectedAccountId) : ""}
                onChange={(v) => v && setSelectedAccountId(Number(v))}
                placeholder="Choose the account"
                options={accounts.map((a) => ({ value: String(a.id), label: `${a.name} · ${inr(a.balance)}${a.is_active ? "" : " (not active)"}` }))}
              />
              <DateRangeInput from={bookFrom} to={bookTo} onChange={(f, t) => { setBookFrom(f); setBookTo(t); }} />
              <Button size="sm" variant="outline" onClick={() => void loadBook()} disabled={loadingBook}>
                <RefreshCw className={cn("h-3.5 w-3.5", loadingBook && "animate-spin")} /> Refresh
              </Button>
            </div>

            {selectedAccount && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-base font-semibold">{selectedAccount.name}</h2>
                  <p className="text-xs text-muted-foreground">
                    {[typeWord[selectedAccount.type] ?? selectedAccount.type, selectedAccount.code, selectedAccount.bank_name, selectedAccount.account_no, selectedAccount.location_name, selectedAccount.is_active ? null : "Not active"].filter(Boolean).join(" · ")}
                  </p>
                </div>
                {can("banking.manage") && (
                  <Button size="sm" variant="outline" aria-label={`Edit ${selectedAccount.name}`}
                    onClick={() => navigate(`/accounts/cash-bank/accounts/${selectedAccount.id}/edit`, { state: { account: selectedAccount } })}>
                    <Pencil className="h-3.5 w-3.5" /> Edit account
                  </Button>
                )}
              </div>
            )}

            {book && (
              <div className="space-y-4">
                <FigureRow items={[
                  { label: "Opening", value: inr(book.opening), sub: formatDate(book.from) },
                  { label: "Money in", value: inr(book.total_in), tone: "good" },
                  { label: "Money out", value: inr(book.total_out), tone: "warn" },
                  { label: "Closing", value: inr(book.closing), sub: formatDate(book.to) },
                ]} />
                <MiniTable
                  rows={book.lines}
                  empty="No money came in or went out in these dates"
                  columns={[
                    { label: "Date", render: (l) => formatDate(l.mv_date) },
                    {
                      label: "Document",
                      render: (l) => <><strong>{l.doc_no}</strong><small className={small}>{modeWord(l.method)}</small></>,
                    },
                    {
                      label: "Party and details",
                      render: (l) => <PartyNarration party={l.party_name} narration={l.narration} />,
                    },
                    { label: "In", align: "right", render: (l) => (l.direction === "in" ? <span className="text-success">{inr(l.amount)}</span> : "—") },
                    { label: "Out", align: "right", render: (l) => (l.direction === "out" ? <span className="text-warning">{inr(l.amount)}</span> : "—") },
                    { label: "Balance", align: "right", render: (l) => <span className="font-semibold">{inr(l.balance)}</span> },
                  ]}
                />
              </div>
            )}
          </div>
        )}

        {tab === "day_book" && (
          <div data-list-card="" className="space-y-4 rounded-xl border bg-card p-4 shadow-sm">
            <div className="flex flex-wrap items-center gap-2 border-b pb-3">
              <DateInput aria-label="Day" value={dayDate} onChange={setDayDate} presets={["today", "yesterday"]} />
              <Button variant="outline" size="sm" onClick={() => void loadDayBook()} disabled={loadingDay}>
                <RefreshCw className={cn("h-3.5 w-3.5", loadingDay && "animate-spin")} /> Refresh
              </Button>
              <p className="text-xs text-muted-foreground">Every invoice, bill, note and payment of this day</p>
            </div>

            {dayBook && (
              <div className="grid gap-4 lg:grid-cols-2">
                <Panel title="Invoices, bills and notes" subtitle={`${dayBook.documents.length} on this day`}>
                  <MiniTable
                    rows={dayBook.documents}
                    empty="None on this day"
                    columns={[
                      { label: "Type", render: (d) => d.kind },
                      {
                        label: "Document",
                        render: (d) => (
                          <button
                            type="button"
                            onClick={() => navigate(d.link)}
                            className="cursor-pointer font-semibold text-primary hover:underline"
                          >
                            {d.doc_no}
                          </button>
                        ),
                      },
                      { label: "Party", render: (d) => <div className="whitespace-normal">{d.party_name || "—"}</div> },
                      { label: "Amount", align: "right", render: (d) => <span className="font-semibold">{inr(d.amount)}</span> },
                    ]}
                  />
                </Panel>

                <Panel title="Money in and out" subtitle={`${dayBook.money.length} entries · In ${inr(dayBook.totals.money_in)} · Out ${inr(dayBook.totals.money_out)}`}>
                  <MiniTable
                    rows={dayBook.money}
                    empty="None on this day"
                    columns={[
                      { label: "Account", render: (m) => <div className="whitespace-normal">{m.account_name}</div> },
                      { label: "Document", render: (m) => <strong>{m.doc_no}</strong> },
                      { label: "Party and details", render: (m) => <PartyNarration party={m.party_name} narration={m.narration} /> },
                      {
                        label: "Amount",
                        align: "right",
                        render: (m) => (
                          <span className={cn("font-semibold", m.direction === "in" ? "text-success" : "text-warning")}>
                            {m.direction === "in" ? "+" : "-"}
                            {inr(m.amount)}
                          </span>
                        ),
                      },
                    ]}
                  />
                </Panel>
              </div>
            )}
          </div>
        )}

        {tab === "contra" && (
          <ListShell
            list={contraList}
            columns={contraColumns}
            searchPlaceholder="Transfer, account or reference…"
            empty="No transfers yet"
            itemLabel="transfers"
            rowLabel={(r) => r.contra_no}
            rowActions={(r) => can("banking.manage") && r.status === "posted" ? (
              <DropdownMenuItem className="text-destructive" onSelect={() => void cancelContra(r.id)}><Ban className="h-4 w-4" /> Cancel transfer</DropdownMenuItem>
            ) : null}
            mainFilter={
              <>
                <NativeSelect
                  aria-label="Status"
                  value={contraList.filters.status ?? ""}
                  onChange={(v) => contraList.setFilter("status", v)}
                  placeholder="All statuses"
                  options={[
                    { value: "posted", label: "Posted" },
                    { value: "cancelled", label: "Cancelled" },
                  ]}
                />
                <DateRangeInput from={contraList.filters.from ?? ""} to={contraList.filters.to ?? ""} onChange={(from, to) => contraList.setFilters({ from, to })} />
              </>
            }
          />
        )}

        {tab === "cheques" && (
          <ListShell
            list={chequeList}
            columns={chequeColumns}
            searchPlaceholder="Cheque, party or bank…"
            empty="No cheques found"
            itemLabel="cheques"
            rowLabel={(r) => `cheque ${r.cheque_no}`}
            rowActions={chequeActions}
            mainFilter={
                <NativeSelect
                  aria-label="Cheque status"
                  value={chequeList.filters.status ?? ""}
                  onChange={(v) => chequeList.setFilter("status", v)}
                  placeholder="All statuses"
                  options={[
                    { value: "open", label: "Not cleared yet" },
                    { value: "received", label: "In hand" },
                    { value: "deposited", label: "Deposited" },
                    { value: "issued", label: "Issued" },
                    { value: "cleared", label: "Cleared" },
                    { value: "bounced", label: "Bounced" },
                    { value: "cancelled", label: "Cancelled" },
                  ]}
                />
            }
            moreFilters={
              <>
                <NativeSelect
                  aria-label="Received or issued"
                  value={chequeList.filters.direction ?? ""}
                  onChange={(v) => chequeList.setFilter("direction", v)}
                  placeholder="Received and issued"
                  options={[
                    { value: "in", label: "Received" },
                    { value: "out", label: "Issued" },
                  ]}
                />
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={chequeList.filters.post_dated === "1"}
                    onCheckedChange={(v) => chequeList.setFilter("post_dated", v ? "1" : "")}
                  />
                  <span>Only cheques dated later than today</span>
                </label>
              </>
            }
          />
        )}

        {tab === "reconciliation" && (
          <div data-list-card="" className="bg-card rounded-xl border shadow-sm p-4 space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-3 border-b pb-3">
              <div className="flex flex-wrap items-end gap-3">
                <Field label="Bank account">
                  <NativeSelect
                    value={reconAccountId ? String(reconAccountId) : ""}
                    onChange={(v) => confirmDiscard(() => setReconAccountId(v ? Number(v) : null))}
                    options={accounts
                      .filter((a) => a.type !== "cash")
                      .map((a) => ({ value: String(a.id), label: `${a.name} (${a.code})` }))}
                  />
                </Field>
                <Field label="Month">
                  <MonthInput value={reconMonth} onChange={(v) => confirmDiscard(() => setReconMonth(v))} />
                </Field>
                <Button variant="outline" size="sm" onClick={() => void loadRecon()} disabled={loadingRecon}>
                  <RefreshCw className={cn("mr-1.5 h-3.5 w-3.5", loadingRecon && "animate-spin")} /> Refresh
                </Button>
              </div>
              {can("banking.manage") && recon && (
                <div className="flex flex-wrap items-center gap-2">
                  {(can("expenses.record") || can("accounts.manage")) && (
                    <Button size="sm" variant="outline" onClick={() => setFeeOpen(true)}>
                      <Receipt className="mr-1.5 h-3.5 w-3.5" /> Record bank fee
                    </Button>
                  )}
                  <Button size="sm" onClick={() => void saveReconciliation()} disabled={savingRecon}>
                    <Save className="mr-1.5 h-3.5 w-3.5" /> {savingRecon ? "Saving…" : "Save bank dates"}
                  </Button>
                </div>
              )}
            </div>

            {recon && (() => {
              let liveUnIn = 0;
              let liveUnOut = 0;
              for (const l of recon.lines) {
                const editedDate = reconEdits[`${l.doc_type}:${l.doc_id}`] ?? "";
                const isCleared = Boolean(editedDate && editedDate <= recon.to);
                if (!isCleared) {
                  if (l.direction === "in") liveUnIn += l.amount;
                  else liveUnOut += l.amount;
                }
              }
              const liveExpectedBank = Math.round((recon.book_balance - liveUnIn + liveUnOut) * 100) / 100;
              const hasEnteredStmt = statementBalance.trim() !== "" && !Number.isNaN(Number(statementBalance));
              const enteredStmtVal = hasEnteredStmt ? Number(statementBalance) : (recon.statement_balance ?? null);
              const liveDiscrepancy = enteredStmtVal !== null ? Math.round((enteredStmtVal - liveExpectedBank) * 100) / 100 : null;

              return (
                <>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6 text-xs">
                    <div className="rounded-lg border bg-muted/20 p-3">
                      <div className="text-muted-foreground">Balance in our book</div>
                      <div className="mt-1 text-base font-bold tabular-nums">{inr(recon.book_balance)}</div>
                    </div>
                    <div className="rounded-lg border bg-muted/20 p-3">
                      <div className="text-muted-foreground">Received, not in bank yet</div>
                      <div className="mt-1 text-base font-semibold tabular-nums text-warning">-{inr(liveUnIn)}</div>
                    </div>
                    <div className="rounded-lg border bg-muted/20 p-3">
                      <div className="text-muted-foreground">Paid, not taken by bank yet</div>
                      <div className="mt-1 text-base font-semibold tabular-nums text-success">+{inr(liveUnOut)}</div>
                    </div>
                    <div className="rounded-lg border bg-primary/5 p-3">
                      <div className="text-muted-foreground">Bank should show</div>
                      <div className="mt-1 text-base font-bold tabular-nums text-primary">{inr(liveExpectedBank)}</div>
                    </div>
                    <div className="rounded-lg border bg-muted/20 p-3">
                      <div className="text-muted-foreground">Statement shows</div>
                      <div className="mt-1 text-base font-bold tabular-nums">
                        {enteredStmtVal !== null ? inr(enteredStmtVal) : <span className="text-xs font-normal text-muted-foreground">Not entered</span>}
                      </div>
                    </div>
                    <div className={cn("rounded-lg border p-3", liveDiscrepancy === null ? "bg-muted/20" : Math.abs(liveDiscrepancy) < 0.005 ? "bg-success/10" : "bg-warning/10")}>
                      <div className="text-muted-foreground">Difference</div>
                      <div className={cn("mt-1 text-base font-bold tabular-nums", liveDiscrepancy === null ? "text-muted-foreground text-xs font-normal" : Math.abs(liveDiscrepancy) < 0.005 ? "text-success" : "text-warning")}>
                        {liveDiscrepancy === null ? "Enter the closing balance" : Math.abs(liveDiscrepancy) < 0.005 ? `${inr(0)} matched` : inr(liveDiscrepancy)}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 rounded-xl border bg-muted/15 p-3 sm:grid-cols-3">
                    <Field label="Closing balance on the statement">
                      <MoneyInput
                        allowNegative
                        value={statementBalance}
                        onChange={setStatementBalance}
                        disabled={!can("banking.manage")}
                      />
                    </Field>
                    <Field label="Statement date">
                      <DateInput
                        value={statementDate}
                        onChange={setStatementDate}
                        presets={["today"]}
                        disabled={!can("banking.manage")}
                      />
                    </Field>
                    <Field label="Notes">
                      <Input
                        value={statementNotes}
                        onChange={(e) => setStatementNotes(e.target.value)}
                        placeholder="Statement number, or why there is a difference"
                        disabled={!can("banking.manage")}
                      />
                    </Field>
                  </div>

                  <MiniTable
                    rows={recon.lines}
                    empty="No bank entries in this month"
                    columns={[
                      { label: "Date", render: (l) => formatDate(l.date) },
                      {
                        label: "Document",
                        render: (l) => (
                          <div>
                            <strong>{l.doc_no}</strong>
                            <div className="text-xs text-muted-foreground">{modeWord(l.method)}{l.cheque_date && ` · Cheque ${formatDate(l.cheque_date)}`}</div>
                          </div>
                        ),
                      },
                      { label: "Party and details", render: (l) => <PartyNarration party={l.party_name} narration={l.narration} /> },
                      {
                        label: "Amount",
                        align: "right",
                        render: (l) => (
                          <span className={cn("font-semibold", l.direction === "in" ? "text-success" : "text-warning")}>
                            {l.direction === "in" ? "+" : "-"}
                            {inr(l.amount)}
                          </span>
                        ),
                      },
                      {
                        label: "Date in bank",
                        width: "w-48",
                        align: "right",
                        render: (l) => {
                          const k = `${l.doc_type}:${l.doc_id}`;
                          const val = reconEdits[k] ?? "";
                          const minDate = l.cheque_date && l.cheque_date > l.date ? l.cheque_date : l.date;
                          return (
                            <div className="flex flex-wrap items-center gap-1.5 sm:inline-flex sm:flex-nowrap">
                              <DateInput
                                value={val}
                                onChange={(v) => setReconEdits({ ...reconEdits, [k]: v })}
                                presets={[]}
                                className="[&_input]:h-7 [&_input]:w-32 [&_input]:text-xs sm:[&_input]:w-40"
                                disabled={!can("banking.manage")}
                              />
                              {can("banking.manage") && !val && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 px-2 text-xs"
                                  onClick={() => setReconEdits({ ...reconEdits, [k]: minDate })}
                                  title="Same as our date" aria-label="Same as our date"
                                >
                                  <CheckCircle2 className="h-3.5 w-3.5 text-success" />
                                </Button>
                              )}
                            </div>
                          );
                        },
                      },
                    ]}
                  />

                  {recon.checkpoints && recon.checkpoints.length > 0 && (
                    <div className="space-y-2 pt-2">
                      <h3 className="text-sm font-semibold">Saved statements</h3>
                      <MiniTable
                        rows={recon.checkpoints}
                        columns={[
                          { label: "Month", render: (c) => <strong>{c.month}</strong> },
                          { label: "Statement date", render: (c) => formatDate(c.statement_date) },
                          { label: "Statement shows", align: "right", render: (c) => inr(c.statement_balance) },
                          { label: "Bank should show", align: "right", render: (c) => inr(c.adjusted_bank_balance) },
                          {
                            label: "Difference",
                            align: "right",
                            render: (c) => (
                              <span className={cn("font-semibold tabular-nums", Math.abs(c.discrepancy) < 0.005 ? "text-success" : "text-warning")}>
                                {inr(c.discrepancy)}
                              </span>
                            ),
                          },
                          { label: "Notes", render: (c) => c.notes || "—" },
                          { label: "Saved by", render: (c) => c.reconciled_by_name || "—" },
                        ]}
                      />
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        )}
      </TabbedList>

      {/* Bounce Cheque Dialog */}
      {bounceCheque && (
        <BounceChequeDialog
          cheque={bounceCheque}
          onClose={() => setBounceCheque(null)}
          onBounced={() => {
            setBounceCheque(null);
            chequeList.reload();
            void loadAccounts();
          }}
        />
      )}

      {/* Deposit / Clear Cheque Dialog (GA4A-15) */}
      {transitionCheque && (
        <ChequeTransitionDialog
          cheque={transitionCheque.cheque}
          action={transitionCheque.action}
          accounts={accounts.filter((a) => a.is_active && a.type !== "cash")}
          onClose={() => setTransitionCheque(null)}
          onDone={() => {
            setTransitionCheque(null);
            chequeList.reload();
            void loadAccounts();
            if (tab === "reconciliation") void loadRecon();
          }}
        />
      )}

      {/* Undo Cheque Clearance Dialog (GA4A-14) */}
      {unclearCheque && (
        <ReasonDialog
          title={`Undo clearing of cheque ${unclearCheque.cheque_no}`}
          description="The cheque goes back to what it was before it was cleared."
          label="Why undo it?"
          submit="Undo clearing"
          onClose={() => setUnclearCheque(null)}
          onSubmit={async (reason) => {
            const res = await api.post(`/cheques/${unclearCheque.id}/unclear`, { reason: reason.trim() });
            setUnclearCheque(null);
            chequeList.reload();
            void loadAccounts();
            if (tab === "reconciliation") void loadRecon();
            return res;
          }}
        />
      )}

      {/* Record Bank Fee Expense Dialog (GA4A-15 / D-26) */}
      {feeOpen && reconAccountId && (
        <RecordBankFeeDialog
          accountId={reconAccountId}
          accountName={accounts.find((a) => a.id === reconAccountId)?.name || "Bank Account"}
          defaultDate={recon?.to && recon.to <= todayIso() ? recon.to : todayIso()}
          onClose={() => setFeeOpen(false)}
          onRecorded={() => {
            setFeeOpen(false);
            void loadRecon(recon);
            void loadAccounts();
          }}
        />
      )}
    </Screen>
  );
}

/** A new money account as the form starts it. */
// eslint-disable-next-line react-refresh/only-export-components
export const newMoneyAccount = (): Record<string, any> => ({
  name: "",
  type: "bank" as MoneyAccount["type"],
  location_id: null as number | null,
  bank_name: "",
  account_no: "",
  ifsc: "",
  opening_balance: "0",
  opening_date: "2024-04-01",
  is_active: true,
});

/** A money account row mapped for editing in MoneyAccountForm. */
// eslint-disable-next-line react-refresh/only-export-components
export const moneyAccountToForm = (a: MoneyAccount): Record<string, any> => ({
  id: a.id,
  title_name: a.name,
  name: a.name ?? "",
  type: a.type ?? "bank",
  location_id: a.location_id ?? null,
  bank_name: a.bank_name ?? "",
  account_no: a.account_no ?? "",
  ifsc: a.ifsc ?? "",
  opening_balance: String(a.opening_balance ?? 0),
  opening_date: a.opening_date ?? "2024-04-01",
  is_active: a.is_active ?? true,
  version: versionOf(a),
});

/** Add or edit a cash/bank account: on its own page from AC-07 (MoneyAccountFormPage); FormDialog draws it as a page there. */
export function MoneyAccountForm({
  form,
  setForm,
  onDone,
}: {
  form: Record<string, any>;
  setForm: (f: Record<string, any> | null) => void;
  onDone: (id: number) => void;
}) {
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  const isEdit = Boolean(form.id);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && setForm(null)}
      title={isEdit ? `Edit ${form.title_name || form.name || "account"}` : "New money account"}
      subtitle="A cash box, bank, UPI or card account"
      size="md"
      submitLabel="Save account"
      successMessage="Money account saved"
      onSubmit={async ({ idempotencyKey }) => {
        if (!String(form.name || "").trim()) {
          throw new Error("Enter the account name");
        }
        const payload = {
          name: String(form.name).trim(),
          type: form.type,
          location_id: form.location_id ?? undefined,
          bank_name: String(form.bank_name || "").trim() || undefined,
          account_no: String(form.account_no || "").trim() || undefined,
          ifsc: String(form.ifsc || "").trim().toUpperCase() || undefined,
          opening_balance: Number(form.opening_balance || 0),
          opening_date: form.opening_date || undefined,
          is_active: Boolean(form.is_active),
        };
        const res = isEdit
          ? await api.put<{ id: number }>(`/money-accounts/${form.id}`, { ...payload, version: versionOf(form) })
          : await api.post<{ id: number }>("/money-accounts", payload, { idempotencyKey });
        onDone(res.data?.id ?? form.id);
        return res;
      }}
    >
      <FieldGroup title="Account" icon={Landmark}>
        <Field label="Type" required className="sm:col-span-2">
          <ChoiceChips
            value={form.type}
            onChange={(v) => set("type", String(v) as MoneyAccount["type"])}
            options={[
              { value: "cash", label: "Cash" },
              { value: "bank", label: "Bank" },
              { value: "upi", label: "UPI" },
              { value: "card", label: "Card" },
            ]}
          />
        </Field>
        <Field label="Account name" required>
          <Input autoFocus value={form.name ?? ""} onChange={(e) => set("name", e.target.value)} placeholder="HDFC current account" />
        </Field>
        <Field label="Location" hint="For the cash box of a shop">
          <LocationSelect value={form.location_id ?? null} onChange={(v) => set("location_id", v)} placeholder="All / head office" />
        </Field>
        {form.type !== "cash" && (
          <>
            <Field label="Bank name">
              <Input value={form.bank_name ?? ""} onChange={(e) => set("bank_name", e.target.value)} placeholder="Karur Vysya Bank" />
            </Field>
            <Field label="Account number">
              <Input value={form.account_no ?? ""} onChange={(e) => set("account_no", e.target.value)} className="max-w-xs font-mono" />
            </Field>
            <Field label="IFSC code">
              <CodeInput length={11} value={form.ifsc ?? ""} onChange={(v) => set("ifsc", v)} placeholder="KVBK0001234" />
            </Field>
          </>
        )}
      </FieldGroup>
      <FieldGroup title="Opening balance" icon={IndianRupee}>
        <Field label="Amount">
          <MoneyInput allowNegative value={form.opening_balance ?? "0"} onChange={(v) => set("opening_balance", v)} />
        </Field>
        <Field label="On date">
          <DateInput value={form.opening_date ?? ""} onChange={(v) => set("opening_date", v)} presets={[]} />
        </Field>
        {isEdit && (
          <div className="sm:col-span-2">
            <SwitchRow label="Account is active" checked={Boolean(form.is_active)} onChange={(v) => set("is_active", v)} />
          </div>
        )}
      </FieldGroup>
    </FormDialog>
  );
}

/** A new contra transfer as the form starts it. */
// eslint-disable-next-line react-refresh/only-export-components
export const newContra = (accounts: MoneyAccount[] = []): Record<string, any> => ({
  contra_date: todayIso(),
  from_account_id: accounts[0] ? String(accounts[0].id) : "",
  to_account_id: accounts[1] ? String(accounts[1].id) : "",
  amount: "",
  reference: "",
  notes: "",
});

/** Record a contra transfer: on its own page from AC-07 (ContraFormPage); FormDialog draws it as a page there. */
export function ContraForm({
  form,
  setForm,
  accounts,
  onDone,
}: {
  form: Record<string, any>;
  setForm: (f: Record<string, any> | null) => void;
  accounts: MoneyAccount[];
  onDone: (id: number) => void;
}) {
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  const accountOptions = accounts.map((a) => ({ value: String(a.id), label: `${a.name} (${inr(a.balance)})` }));

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && setForm(null)}
      title="Transfer money" confirmSubmit={{ title: "Record this transfer?", body: `${inr(Number(form.amount || 0))} will move between the two accounts.`, confirmLabel: "Record transfer" }}
      subtitle="Cash put in the bank, cash taken out, or bank to bank"
      size="sm"
      summary={<FormSummary rows={[
        { label: "From", value: accounts.find((a) => String(a.id) === String(form.from_account_id))?.name ?? "—" },
        { label: "To", value: accounts.find((a) => String(a.id) === String(form.to_account_id))?.name ?? "—" },
        { label: "Amount", value: inr(Number(form.amount || 0)), strong: true },
      ]} />}
      submitLabel="Record transfer"
      successMessage={(r) => ((r as { data?: { warning?: string | null } } | null)?.data?.warning ? "" : "Transfer recorded")}
      onSubmit={async ({ idempotencyKey }) => {
        if (!form.from_account_id || !form.to_account_id || form.from_account_id === form.to_account_id || Number(form.amount) <= 0) {
          throw new Error("Choose two different accounts and enter the amount");
        }
        const res = await api.post<{ id: number; warning?: string | null }>(
          "/contra",
          {
            contra_date: form.contra_date,
            from_account_id: Number(form.from_account_id),
            to_account_id: Number(form.to_account_id),
            amount: Number(form.amount),
            reference: String(form.reference || "").trim() || undefined,
            notes: String(form.notes || "").trim() || undefined,
          },
          { idempotencyKey },
        );
        if (res.data.warning) toast.warning(res.data.warning);
        onDone(res.data.id);
        return res;
      }}
    >
      <FieldGroup title="Transfer" icon={ArrowLeftRight}>
        <Field label="From" required>
          <NativeSelect
            value={form.from_account_id ?? ""}
            onChange={(v) => setForm({ ...form, from_account_id: v, to_account_id: form.to_account_id === v ? "" : form.to_account_id })}
            options={accountOptions}
          />
        </Field>
        <Field label="To" required>
          <NativeSelect
            value={form.to_account_id ?? ""}
            onChange={(v) => set("to_account_id", v)}
            placeholder={form.from_account_id ? "Choose the account" : "Choose From first"}
            disabled={!form.from_account_id}
            options={accountOptions.filter((a) => a.value !== String(form.from_account_id ?? ""))}
          />
        </Field>
        <Field label="Amount" required>
          <MoneyInput min={0.01} value={form.amount ?? ""} onChange={(v) => set("amount", v)} />
        </Field>
        <Field label="Date" required>
          <DateInput max={todayIso()} value={form.contra_date ?? ""} onChange={(v) => set("contra_date", v)} presets={["today", "yesterday"]} />
        </Field>
        <Field label="Reference">
          <Input className="max-w-xs" value={form.reference ?? ""} onChange={(e) => set("reference", e.target.value)} placeholder="Deposit slip or UTR" />
        </Field>
        <Field label="Note" className="sm:col-span-2">
          <Textarea rows={2} value={form.notes ?? ""} onChange={(e) => set("notes", e.target.value)} placeholder="Counter cash put in the bank" />
        </Field>
      </FieldGroup>
    </FormDialog>
  );
}

function BounceChequeDialog({
  cheque,
  onClose,
  onBounced,
}: {
  cheque: ChequeRow;
  onClose: () => void;
  onBounced: () => void;
}) {
  const [date, setDate] = useState(() => todayIso());
  const [reason, setReason] = useState("Insufficient funds");
  const [charges, setCharges] = useState("0");
  const [bankFee, setBankFee] = useState("0");

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Cheque ${cheque.cheque_no} bounced`} confirmSubmit={{ title: `Mark cheque ${cheque.cheque_no} as bounced?`, body: "The payment is void, its invoices are open again, and the charges you entered are recorded.", confirmLabel: "Mark bounced", destructive: true }}
      description={`The invoices it paid are open again. A charge to the customer makes a debit note on ${cheque.party_name}. Our bank fee is recorded as an expense.`}
      size="sm"
      submitLabel="Mark bounced"
      destructive
      successMessage={(r) => (r as { message?: string } | null)?.message || "Cheque marked bounced"}
      onSubmit={async ({ idempotencyKey }) => {
        if (!reason.trim()) {
          throw new Error("Write why it bounced");
        }
        const res = await api.post(
          `/cheques/${cheque.id}/bounce`,
          {
            date,
            reason: reason.trim(),
            charges: Number(charges || 0),
            bank_fee: Number(bankFee || 0),
          },
          { idempotencyKey },
        );
        onBounced();
        return res;
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Date" required>
          <DateInput value={date} onChange={setDate} presets={["today", "yesterday"]} />
        </Field>
        <Field label="Charge to the customer">
          <MoneyInput value={charges} onChange={setCharges} />
        </Field>
        <Field label="Fee our bank took" className="sm:col-span-2">
          <MoneyInput value={bankFee} onChange={setBankFee} />
        </Field>
        <Field label="Why it bounced" required className="sm:col-span-2">
          <Textarea rows={2} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Not enough money, signature does not match" />
        </Field>
      </div>
    </FormDialog>
  );
}

function ChequeTransitionDialog({
  cheque,
  action,
  accounts,
  onClose,
  onDone,
}: {
  cheque: ChequeRow;
  action: "deposit" | "clear";
  accounts: MoneyAccount[];
  onClose: () => void;
  onDone: () => void;
}) {
  const defaultDate = action === "clear" && cheque.cheque_date && cheque.cheque_date > todayIso() ? cheque.cheque_date : todayIso();
  const [date, setDate] = useState(defaultDate);
  const [accountId, setAccountId] = useState(() => (cheque.account_id ? String(cheque.account_id) : accounts[0] ? String(accounts[0].id) : ""));
  const isDeposit = action === "deposit";

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`${isDeposit ? "Deposit" : "Clear"} cheque ${cheque.cheque_no}`}
      description={
        isDeposit
          ? `${cheque.party_name} · ${inr(cheque.amount)}. Enter when and where it was deposited.`
          : `${cheque.party_name} · ${inr(cheque.amount)}. Enter the date the bank cleared it.`
      }
      size="sm"
      submitLabel={isDeposit ? "Mark deposited" : "Mark cleared"}
      successMessage={isDeposit ? "Cheque marked deposited" : "Cheque marked cleared"}
      onSubmit={async () => {
        const res = await api.post(`/cheques/${cheque.id}/${action}`, {
          date,
          account_id: accountId ? Number(accountId) : undefined,
        });
        onDone();
        return res;
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={isDeposit ? "Deposit date" : "Cleared on"} required>
          <DateInput value={date} onChange={setDate} presets={["today", "yesterday"]} />
        </Field>
        <Field label="Bank account" required>
          <NativeSelect
            value={accountId}
            onChange={setAccountId}
            options={accounts.map((a) => ({ value: String(a.id), label: `${a.name} (${a.code})` }))}
          />
        </Field>
      </div>
    </FormDialog>
  );
}

function RecordBankFeeDialog({
  accountId,
  accountName,
  defaultDate,
  onClose,
  onRecorded,
}: {
  accountId: number;
  accountName: string;
  defaultDate: string;
  onClose: () => void;
  onRecorded: () => void;
}) {
  const [date, setDate] = useState(defaultDate);
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("Bank statement charges");
  const [reference, setReference] = useState("");

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Record bank fee · ${accountName}`}
      description="It is saved as an expense of this account and is already matched with the bank."
      size="sm"
      submitLabel="Record bank fee"
      disabled={Number(amount) <= 0 || !description.trim()}
      successMessage={(r) => (r as { message?: string } | null)?.message || "Bank fee recorded"}
      onSubmit={async ({ idempotencyKey }) => {
        const res = await api.post(
          "/bank-reconciliation/fee",
          {
            account_id: accountId,
            date,
            amount: Number(amount),
            description: description.trim(),
            reference: reference.trim() || undefined,
            clear: true,
          },
          { idempotencyKey },
        );
        onRecorded();
        return res;
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Date" required>
          <DateInput max={todayIso()} value={date} onChange={setDate} presets={["today", "yesterday"]} />
        </Field>
        <Field label="Amount" required>
          <MoneyInput min={0.01} value={amount} onChange={setAmount} />
        </Field>
        <Field label="Details" required className="sm:col-span-2">
          <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Monthly SMS or NEFT charges" />
        </Field>
        <Field label="Reference" className="sm:col-span-2">
          <Input className="max-w-xs" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="From the bank statement" />
        </Field>
      </div>
    </FormDialog>
  );
}
