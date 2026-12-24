import { useState, type ReactNode } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { BadgeIndianRupee, CheckCircle2, GraduationCap, MapPin, XCircle } from "lucide-react";
import { FigureRow, Screen } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormRoute } from "@/components/erp/formSurface";
import { Checks } from "@/components/erp/RecordDrawer";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { DateRangeInput } from "@/components/forms";
import { FilterSelect } from "@/components/FilterSelect";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { formatDateTime, inr } from "@/lib/format";
import { MoneyDialog, type StudentDetail } from "@/pages/sales/Students";
import { StudentPicker } from "@/pages/pos/StudentPicker";

interface Entry { id: number; entry_no: string; student_id: number; student_name: string; student_code: string; admission_no: string | null; class_name: string | null; school_name: string; kind: string; amount: number; method: string | null; reference: string | null; purpose: string | null; note: string | null; location_name: string | null; by_name: string | null; bill_no: string | null; so_no?: string | null; created_at: string }
interface Approval { id: number; request_no: string; kind: string; kind_label: string; ref_id: number; amount: number; reason: string; status: string; requested_by_name: string; decided_by_name: string | null; decision_note: string | null; location_name: string | null; created_at: string; can_decide: boolean; payload: { method?: string; student_name?: string; student_code?: string; school_name?: string; so_no?: string; reference?: string } | null }
interface Summary { totals: { deposits: number; applied: number; refunds: number; balance: number }; pending_refunds: number }

/**
 * SL-04 Advances & Refunds section hosted inside SL-07 Counter & Cash.
 */
export function AdvancesScreen({ topTabs }: { topTabs?: ReactNode }) {
  const { can } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [view, setView] = useState<"ledger" | "approvals">(can("refunds.approve") ? "approvals" : "ledger");
  if (params.get("advance") === "new" && can("advances.collect")) {
    const back = new URLSearchParams(params);
    back.delete("advance");
    const path = `/sales/shifts?${back.toString()}`;
    const close = () => { setView("ledger"); navigate(path, { replace: true }); };
    return <FormRoute backTo={path} backLabel="Advance ledger" code="SL-07">
      <TakeAdvance locationId={Number(params.get("location_id")) || null} onClose={close} />
    </FormRoute>;
  }
  return view === "ledger"
    ? <Ledger onApprovals={() => setView("approvals")} topTabs={topTabs} />
    : <Approvals onLedger={() => setView("ledger")} topTabs={topTabs} />;
}

/** Legacy `/sales/advances` URL: forwards into SL-07 Counter & Cash → Advances & refunds. */
export default function Advances() {
  const [params] = useSearchParams();
  const next = new URLSearchParams(params);
  next.set("view", "advances");
  return <Navigate to={`/sales/shifts?${next.toString()}`} replace />;
}

function Ledger({ onApprovals, topTabs }: { onApprovals: () => void; topTabs?: ReactNode }) {
  const { schools, stockLocations } = useReference();
  const { can } = useAuth();
  const navigate = useNavigate();
  const [, setParams] = useSearchParams();
  const list = useServerList<Entry, Summary>(listFetcher("/advances"), { defaultSort: "date", defaultDir: "desc", filterKeys: ["kind", "school_id", "location_id", "from", "to"] });
  const t = list.summary?.totals;
  const columns: Column<Entry>[] = [
    { key: "date", label: "When", sortKey: "date", render: (r) => <div data-list-cell=""><p><strong>{formatDateTime(r.created_at)}</strong><small>{r.entry_no}</small></p></div> },
    { key: "student", label: "Student", sortKey: "student", render: (r) => <span>{r.student_name}<span className="block text-xs text-muted-foreground">{r.school_name}{r.class_name ? ` · ${r.class_name}` : ""}{r.admission_no ? ` · ID ${r.admission_no}` : ""}</span></span> },
    { key: "kind", label: "What", render: (r) => <span><StatusBadge value={r.kind} label={r.kind === "applied" ? "Used on a bill" : undefined} />{(r.purpose || r.bill_no) && <span className="block text-xs text-muted-foreground">{r.purpose ?? r.bill_no}</span>}</span> },
    { key: "where", label: "Location", render: (r) => <span>{r.location_name ?? "—"}<span className="block text-xs text-muted-foreground">{[r.method, r.reference].filter(Boolean).join(" · ")}</span></span> },
    { key: "recorded", label: "Recorded by", render: (r) => <>{r.by_name ?? "—"}{r.so_no && <small className="block text-muted-foreground">{r.so_no}</small>}</> },
    { key: "amount", label: "Amount", sortKey: "amount", align: "right", render: (r) => <strong className={r.kind === "deposit" ? "text-success" : "text-destructive"}>{r.kind === "deposit" ? "+" : "−"}{inr(r.amount)}</strong> },
  ];
  return (
    <Screen code="SL-07" title="Counter & Cash" description="Student advances by ID, used at delivery; refunds wait for an approver."
      actions={<>
        <Button variant="outline" onClick={onApprovals}>Refunds to approve{list.summary?.pending_refunds ? ` (${list.summary.pending_refunds})` : ""}</Button>
        {can("advances.collect") && <Button onClick={() => setParams((current) => { const next = new URLSearchParams(current); next.set("advance", "new"); return next; })}><BadgeIndianRupee className="h-4 w-4" /> Take advance</Button>}
      </>}>
      {topTabs}
      <FigureRow items={[
        { label: "Advances taken", value: inr(t?.deposits ?? 0) }, { label: "Used on bills", value: inr(t?.applied ?? 0) },
        { label: "Refunded", value: inr(t?.refunds ?? 0) }, { label: "Held now", value: inr(t?.balance ?? 0), tone: "good" },
      ]} />
      <div>
        <ListShell list={list} columns={columns} searchPlaceholder="Student, student ID, entry number or reference…" itemLabel="entries"
          rowHref={(r) => can("students.view") ? `/sales/students/${r.student_id}` : null}
          mainFilter={<FilterSelect icon={MapPin} value={list.filters.location_id} onChange={(v) => list.setFilter("location_id", v)} allLabel="All locations" options={stockLocations.filter((l) => l.type !== "unit").map((l) => ({ value: String(l.id), label: l.name }))} />}
          moreFilters={<>
            <FilterSelect icon={GraduationCap} value={list.filters.school_id} onChange={(v) => list.setFilter("school_id", v)} allLabel="All schools" options={schools.map((s) => ({ value: String(s.id), label: s.name }))} />
            <Field label="Type"><NativeSelect value={list.filters.kind} onChange={(v) => list.setFilter("kind", v)} placeholder="All entries"
              options={[{ value: "deposit", label: "Advances taken" }, { value: "applied", label: "Used" }, { value: "refund", label: "Refunds" }]} /></Field>
            <DateRangeInput from={list.filters.from ?? ""} to={list.filters.to ?? ""} onChange={(from, to) => list.setFilters({ from, to })} />
          </>} />
      </div>
      <Checks items={["Advances are taken at the counter (F2 → student → Take advance) or from the student's page.", "An advance is used on a bill with F5 at the counter.", "Cash advances and cash refunds count in that counter's day close."]} />
    </Screen>
  );
}

function TakeAdvance({ locationId, onClose }: { locationId: number | null; onClose: () => void }) {
  const [chosen, setChosen] = useState<number | null>(null);
  const [student, setStudent] = useState<StudentDetail | null>(null);
  if (student) return <MoneyDialog kind="deposit" student={student} locationId={locationId} onClose={onClose} onDone={() => undefined} />;
  return (
    <FormDialog open onOpenChange={(open) => !open && onClose()} title="Take an advance" size="sm" submitLabel="Continue" disabled={!chosen}
      onSubmit={async () => {
        const result = await api.get<StudentDetail>(`/students/${chosen}`);
        setStudent(result.data);
        return { keepOpen: true, resetDirty: true };
      }}>
      <Field label="Student or customer" required><StudentPicker value={chosen} onChange={(row) => setChosen(row?.id ?? null)} /></Field>
    </FormDialog>
  );
}

function Approvals({ onLedger, topTabs }: { onLedger: () => void; topTabs?: ReactNode }) {
  const { can } = useAuth();
  const list = useServerList<Approval>(listFetcher("/approvals", { kind: "advance_refund" }), { defaultSort: "created", defaultDir: "desc", filterKeys: ["status"], defaultFilters: { status: "pending_approval" }, tabKeys: ["status"] });
  const [decide, setDecide] = useState<{ row: Approval; approve: boolean } | null>(null);
  const columns: Column<Approval>[] = [
    { key: "no", label: "Request", sortKey: "created", render: (r) => <div data-list-cell=""><p><strong>{r.request_no}</strong><small>{formatDateTime(r.created_at)}</small></p></div> },
    { key: "student", label: "Student / school", render: (r) => <span>{r.payload?.student_name ?? `Student #${r.ref_id}`}<small className="block text-muted-foreground">{[r.payload?.student_code, r.payload?.school_name, r.payload?.so_no].filter(Boolean).join(" · ")}</small></span> },
    { key: "who", label: "Asked by", render: (r) => <span>{r.requested_by_name}<span className="block text-xs text-muted-foreground">{r.location_name ?? ""}</span></span> },
    { key: "why", label: "Reason", render: (r) => <span className="line-clamp-2 max-w-[22rem]">{r.reason}</span> },
    { key: "amount", label: "Refund", sortKey: "amount", align: "right", render: (r) => <span><strong className="tabular-nums">{inr(r.amount)}</strong><span className="block text-xs text-muted-foreground">{[r.payload?.method, r.payload?.reference].filter(Boolean).join(" · ")}</span></span> },
    { key: "status", label: "Status", render: (r) => <span><StatusBadge value={r.status} />{r.decided_by_name && <span className="block text-xs text-muted-foreground">{r.decided_by_name}{r.decision_note ? ` — ${r.decision_note}` : ""}</span>}</span> },
  ];
  return (
    <Screen code="SL-07" title="Counter & Cash" description="A refund is paid only when someone other than the person who asked approves it."
      actions={<Button variant="outline" onClick={onLedger}>Advance ledger</Button>}>
      {topTabs}
      <div>
        <ListTabs ariaLabel="Requests" value={list.filters.status ?? "pending_approval"} onValueChange={(v) => list.setFilter("status", v)}
          tabs={[{ value: "pending_approval", label: "Waiting" }, { value: "approved", label: "Approved" }, { value: "rejected", label: "Rejected" }]} />
        <ListShell list={list} columns={columns} rowHref={(r) => can("students.view") ? `/sales/students/${r.ref_id}` : null} rowLabel={(r) => r.request_no}
          itemLabel="requests" empty="No refunds in this view"
          rowActions={(r) => r.can_decide ? <>
            <DropdownMenuItem onSelect={() => setDecide({ row: r, approve: true })}><CheckCircle2 className="h-4 w-4" /> Approve</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setDecide({ row: r, approve: false })}><XCircle className="h-4 w-4" /> Reject</DropdownMenuItem>
          </> : null} />
      </div>
      {decide && <DecideDialog row={decide.row} approve={decide.approve} onClose={() => setDecide(null)} onDone={list.reload} />}
    </Screen>
  );
}

function DecideDialog({ row, approve, onClose, onDone }: { row: Approval; approve: boolean; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} size="sm" title={`${approve ? "Approve" : "Reject"} refund ${row.request_no}`} confirmSubmit={{ title: (`${approve ? "Approve" : "Reject"} refund ${row.request_no}`) + "?", body: "The refund decision will be recorded and an approved refund will reduce the student's advance.", confirmLabel: approve ? `Approve ${inr(row.amount)}` : "Reject" }} submitLabel={approve ? `Approve ${inr(row.amount)}` : "Reject"}
      destructive={!approve} disabled={!approve && !note.trim()}
      description={approve ? `${inr(row.amount)} is written off the student's advance and paid by ${row.payload?.method ?? "cash"}.` : "The advance stays with the student."}
      onSubmit={async () => { const r = await api.post(`/approvals/${row.id}/${approve ? "approve" : "reject"}`, { note: note || null }); onDone(); return r; }}>
      <Field label={approve ? "Note" : "Why not"} required={!approve}><Textarea autoFocus rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
    </FormDialog>
  );
}
