import { useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { ArrowUpCircle, BadgeIndianRupee, Building2, Contact, GraduationCap, Pencil, Phone, Plus, Ruler, Undo2 } from "lucide-react";
import { FigureRow } from "@/components/erp/Screen";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormSummary } from "@/components/erp/FormSections";
import { Checks, DrawerSection, Facts, RecordDrawer } from "@/components/erp/RecordDrawer";
import { LocationSelect, PagedRecordCombobox, PartyPicker, SchoolSelect } from "@/components/erp/Pickers";
import type { LocationType } from "@/types/common";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { MiniTable } from "@/components/erp/MiniTable";
import { Field, NativeSelect } from "@/components/raymond/Field";
import { FilterSelect } from "@/components/FilterSelect";
import { FieldGroup, MoneyInput, PhoneInput, SegmentedControl } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { useFetch } from "@/hooks/useRecord";
import { api, listFetcher } from "@/lib/api/admin";
import { formatDate, formatDateTime, inr } from "@/lib/format";

export type CustomerKind = "student" | "corporate" | "regular";
export interface StudentRow {
  id: number; student_code: string; kind: CustomerKind; school_id: number | null; school_name: string | null; party_id: number | null; client_name: string | null;
  admission_no: string | null; dhobi_no: string | null; loyalty_card_no: string | null; name: string; department: string | null; designation: string | null;
  gender: "male" | "female" | "other" | null; class_name: string | null; class_season: string | null; section: string | null; parent_name: string | null; phone: string | null; notes: string | null;
  balance: number; spent: number; last_bought: string | null; is_active: boolean; version?: number;
}
interface HistoryRow { source: "bill" | "order"; doc_id: number; doc_no: string; on_date: string; class_name: string | null; school_name: string | null; item_name: string; category: string; size: string | null; colour: string | null; pattern_name: string | null; qty: number; amount: number; status: string }
export interface StudentDetail extends StudentRow {
  ledger: { id: number; entry_no: string; kind: string; amount: number; method: string | null; reference: string | null; purpose: string | null; note: string | null; location_name: string | null; by_name: string | null; bill_no: string | null; balance: number; created_at: string }[];
  bills: { id: number; bill_no: string; billed_at: string; net_amount: number; advance_amount: number; status: string; class_name: string | null; location_name: string }[];
  orders: { id: number; so_no: string; order_date: string; required_date: string; status: string; total: number }[];
  top_bills: { id: number; bill_no: string; billed_at: string; net_amount: number }[];
  bill_count: number; next_class: string | null; passes_out: boolean; next_season: string | null;
  class_moves: { season: string | null; from_class: string | null; to_class: string | null; how: string; created_at: string; by_name: string | null }[];
  measurements: { id: number; record_no: string; status: string; fit_type: string; measured_on: string; class_name: string | null; item_name: string; final_size: string | null }[];
  pending_refund: { id: number; request_no: string; amount: number; reason: string; created_at: string } | null;
}
interface StudentSummary { counts: Record<string, number>; advance_total: number }

const KIND_LABEL: Record<CustomerKind, string> = { student: "Student", corporate: "Corporate staff", regular: "Regular customer" };
const genderText = (k: CustomerKind, g: string | null) => (g === "male" ? (k === "student" ? "Boy" : "Male") : g === "female" ? (k === "student" ? "Girl" : "Female") : null);
const whereText = (r: Pick<StudentRow, "kind" | "school_name" | "client_name" | "class_name" | "section" | "department">) =>
  r.kind === "student" ? [r.school_name, r.class_name && `Class ${[r.class_name, r.section].filter(Boolean).join(" ")}`].filter(Boolean).join(" · ")
    : r.kind === "corporate" ? [r.client_name, r.department].filter(Boolean).join(" · ") : "Regular customer";

export function StudentsPanel({ promoteOpen, onPromoteOpenChange }: { promoteOpen?: boolean; onPromoteOpenChange?: (open: boolean) => void }) {
  const { schools } = useReference();
  const { can } = useAuth();
  const list = useServerList<StudentRow, StudentSummary>(listFetcher("/students"), { defaultSort: "name", filterKeys: ["kind", "school_id", "has_advance", "class", "bought", "status"], tabKeys: ["status"] });
  const [promoteLocal, setPromoteLocal] = useState(false);
  const promote = promoteOpen ?? promoteLocal;
  const setPromote = onPromoteOpenChange ?? setPromoteLocal;
  const counts = list.summary?.counts ?? {};
  const group = list.filters.has_advance === "1" ? "adv" : list.filters.bought === "1" ? "top" : list.filters.kind ?? "";

  const columns: Column<StudentRow>[] = [
    { key: "name", label: "Customer", sortKey: "name", render: (r) => <div data-list-cell=""><p><strong>{r.name}</strong><small>{r.student_code} · {KIND_LABEL[r.kind]}{genderText(r.kind, r.gender) ? ` · ${genderText(r.kind, r.gender)}` : ""}</small></p></div> },
    { key: "school", label: "School / client", sortKey: "school", render: (r) => whereText(r) || "—" },
    { key: "ids", label: "ID / dhobi", render: (r) => <span className="font-mono text-xs">{r.admission_no ?? "—"}{r.dhobi_no ? <span className="block text-muted-foreground">Dhobi {r.dhobi_no}</span> : null}{r.loyalty_card_no ? <span className="block text-success">Card {r.loyalty_card_no}</span> : null}</span> },
    { key: "parent", label: "Mobile", render: (r) => <span>{r.phone ?? "—"}{r.parent_name && <span className="block text-xs text-muted-foreground">{r.parent_name}</span>}</span> },
    { key: "spent", label: "Spent", sortKey: "spent", align: "right", render: (r) => r.spent > 0 ? <span className="tabular-nums">{inr(r.spent)}</span> : <span className="text-muted-foreground">—</span> },
    { key: "last", label: "Last bought", sortKey: "last", render: (r) => (r.last_bought ? formatDate(r.last_bought) : "—") },
    { key: "balance", label: "Advance", sortKey: "balance", align: "right", render: (r) => r.balance > 0 ? <strong className="tabular-nums text-success">{inr(r.balance)}</strong> : <span className="text-muted-foreground">—</span> },
  ];

  return (
    <div className="space-y-4">
      <FigureRow items={[{ label: "Students", value: counts.student ?? 0 }, { label: "Corporate staff", value: counts.corporate ?? 0 }, { label: "Regular customers", value: counts.regular ?? 0 }, { label: "Advances held", value: inr(list.summary?.advance_total ?? 0), tone: "good" }]} />
      <div>
        <ListTabs ariaLabel="Customer status" value={list.filters.status ?? ""} onValueChange={(v) => list.setFilter("status", v)}
          tabs={[{ value: "", label: "Active", count: counts.all }, { value: "inactive", label: "Passed out / inactive" }]} />
        <ListShell list={list} columns={columns} searchPlaceholder="Name, mobile, student ID, dhobi no. or parent…" rowHref={(r) => `/sales/students/${r.id}`} rowLabel={(r) => r.name} itemLabel="customers"
          mainFilter={<FilterSelect icon={GraduationCap} value={list.filters.school_id} onChange={(v) => list.setFilter("school_id", v)} allLabel="All schools" options={schools.map((s) => ({ value: String(s.id), label: s.name }))} />}
          moreFilters={<>
            <Field label="Show"><NativeSelect value={group} placeholder="Everyone" onChange={(v) => list.setFilters(
              v === "adv" ? { kind: "", has_advance: "1", bought: "" } : v === "top" ? { kind: "", has_advance: "", bought: "1", sort: "spent", dir: "desc" } : { kind: v, has_advance: "", bought: "" })}
              options={[{ value: "student", label: "Students" }, { value: "corporate", label: "Corporate staff" }, { value: "regular", label: "Regular customers" },
                { value: "top", label: "Top spenders" }, { value: "adv", label: "With an advance" }]} /></Field>
            <Field label="Class"><Input value={list.filters.class ?? ""} onChange={(e) => list.setFilter("class", e.target.value)} /></Field>
          </>}
          rowActions={(r) => can("students.manage") ? <DropdownMenuItem asChild><Link to={`/sales/students/${r.id}/edit`}><Pencil className="h-4 w-4" /> Edit</Link></DropdownMenuItem> : null} />
      </div>
      <Checks items={["A customer is found by the mobile; several on one number are listed to pick from.", "Each bill keeps the class and boy / girl at the sale, so the history keeps the class a piece was bought in.", "Moving up a class is proposed each season (class + 1; class 12 passes out) and confirmed or changed.", "The advance balance is read from the ledger: taken − used − refunded."]} />
      {promote && <PromotionDialog schoolId={list.filters.school_id ? Number(list.filters.school_id) : null} onClose={() => setPromote(false)} onDone={list.reload} />}
    </div>
  );
}

/**
 * Legacy `/sales/students` URL: forwards into SL-05 Customers → Students & people
 * while preserving query filters and `?open=ID`.
 */
export default function Students() {
  const [params] = useSearchParams();
  const openId = params.get("open");
  if (openId && /^[1-9]\d*$/.test(openId)) return <Navigate to={`/sales/students/${openId}`} replace />;
  const next = new URLSearchParams(params);
  next.set("view", "people");
  return <Navigate to={`/sales/customers?${next.toString()}`} replace />;
}

export function StudentDrawer({ id, onClose, onEdit, onChanged }: { id: number | null; onClose: () => void; onEdit?: (s: StudentRow) => void; onChanged?: () => void }) {
  const { can } = useAuth();
  const r = useFetch<StudentDetail>(id ? `/students/${id}` : null);
  const hist = useFetch<HistoryRow[]>(id ? `/students/${id}/history` : null);
  const [dlg, setDlg] = useState<"deposit" | "refund" | null>(null);
  const s = r.data;
  const done = () => { r.reload(); onChanged?.(); };
  return (
    <RecordDrawer open={!!id} onOpenChange={(o) => !o && onClose()} loading={r.loading} error={r.error} wide
      title={s?.name ?? "Customer"} badge={s && <StatusBadge value={s.is_active ? "active" : "inactive"} />}
      figures={s ? [
        { label: "Advance", value: inr(s.balance), tone: s.balance > 0 ? "good" : undefined },
        { label: "Spent", value: inr(s.spent) },
        { label: "Bills", value: s.bill_count },
        { label: "Last purchase", value: formatDate(s.last_bought) },
      ] : undefined}
      subtitle={s && [KIND_LABEL[s.kind], s.student_code].join(" · ")}
      facts={s ? [
        ...(s.kind === "student" && s.school_name ? [{ label: "School", icon: GraduationCap, value: whereText(s) }] : []),
        ...(s.kind === "corporate" && whereText(s) ? [{ label: "Client", icon: Building2, value: whereText(s) }] : []),
        ...(s.phone ? [{ label: "Mobile", icon: Phone, value: s.phone, href: `tel:${s.phone}` }] : []),
      ] : undefined}
      actions={s && <>
        {can("measurements.manage") && <Button asChild size="sm" variant="outline"><Link to={`/sales/measurements/new?customer=${s.id}`}><Ruler className="h-4 w-4" /> Measure</Link></Button>}
        {can("advances.collect") && <Button size="sm" onClick={() => setDlg("deposit")}><BadgeIndianRupee className="h-4 w-4" /> Take advance</Button>}
        {can("refunds.request") && s.balance > 0 && !s.pending_refund && <Button size="sm" variant="outline" onClick={() => setDlg("refund")}><Undo2 className="h-4 w-4" /> Ask for a refund</Button>}
        {can("students.manage") && onEdit && <Button size="sm" variant="outline" onClick={() => onEdit(s)}><Pencil className="h-4 w-4" /> Edit</Button>}
      </>}>
      {s && <>
        <Facts cols={4} items={[
          ...(s.kind !== "regular" ? [[s.kind === "corporate" ? "Employee ID" : "Student ID", s.admission_no] as [string, string | null]] : []), ...(s.kind === "student" ? [["Dhobi no.", s.dhobi_no] as [string, string | null]] : []),
          ["Loyalty card no.", s.loyalty_card_no],
          ["Gender", genderText(s.kind, s.gender)], ...(s.kind === "student" ? [["Parent", s.parent_name] as [string, string | null]] : []),
          ...(s.kind === "corporate" ? [["Designation", s.designation] as [string, string | null]] : []),]} />
        {s.notes && <DrawerSection title="Notes" aside><p className="whitespace-pre-wrap text-sm">{s.notes}</p></DrawerSection>}
        {s.kind === "student" && (s.next_class || s.passes_out) && (
          <p className="rounded-md border border-primary/35 bg-primary/10 px-3 py-2 text-sm text-primary">
            {s.passes_out ? "Class 12 — passes out at the end of this season." : <>Likely next year{s.next_season ? ` (${s.next_season})` : ""}: <strong>Class {s.next_class}</strong>. Confirm or change it with <em>Move up a class</em>.</>}
          </p>
        )}
        {s.pending_refund && <p className="rounded-md bg-warning/10 px-3 py-2 text-sm text-warning">Refund of {inr(s.pending_refund.amount)} ({s.pending_refund.request_no}) is waiting for approval — {s.pending_refund.reason}</p>}
        <DrawerSection title="What they bought">
          {(hist.data?.length ?? 0) >= 500 && <p className="text-xs text-warning">Showing the latest {hist.data?.length} lines only — older purchases are on their bills (Counter → Bills, search the mobile).</p>}
          <MiniTable rows={hist.data ?? []} defaultSort={null} empty="Nothing bought yet" columns={[
            { label: "Date", sortKey: "on_date", sortValue: (h) => h.on_date, render: (h) => <span>{formatDate(h.on_date)}<span className="block text-xs text-muted-foreground">{h.doc_no}</span></span> },
            { label: "Product", sortKey: "item_name", sortValue: (h) => h.item_name, render: (h) => <span>{h.item_name}{h.pattern_name && <span className="block text-xs text-muted-foreground">Pattern {h.pattern_name}</span>}</span> },
            { label: "Size", render: (h) => [h.size, h.colour].filter(Boolean).join(" · ") || "—" },
            { label: "Class then", render: (h) => h.class_name ?? "—" },
            { label: "Qty", align: "right", sortKey: "qty", sortValue: (h) => h.qty, render: (h) => h.qty },
            { label: "Value", align: "right", sortKey: "amount", sortValue: (h) => h.amount, render: (h) => inr(h.amount) },
          ]} />
          {s.top_bills.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Highest bills: {s.top_bills.map((b) => `${b.bill_no} ${inr(b.net_amount)}`).join(" · ")}</p>}
        </DrawerSection>
        {s.measurements.length > 0 && (
          <DrawerSection title="Measurements">
            <MiniTable rows={s.measurements} defaultSort={null} columns={[
              { label: "Garment", render: (m) => <Link className="text-primary hover:underline" to={`/sales/measurements?customer=${s.id}`}>{m.item_name}</Link> },
              { label: "Final size", render: (m) => m.final_size ?? "—" }, { label: "Fit", render: (m) => <StatusBadge value={m.fit_type} /> },
              { label: "Status", render: (m) => <StatusBadge value={m.status} /> }, { label: "Measured", sortKey: "measured_on", sortValue: (m) => m.measured_on, render: (m) => formatDate(m.measured_on) },
            ]} />
          </DrawerSection>
        )}
        {s.orders.length > 0 && (
          <DrawerSection title="Orders">
            <MiniTable rows={s.orders} defaultSort={null} columns={[{ label: "Order", sortKey: "so_no", sortValue: (o) => o.so_no, render: (o) => <Link className="text-primary hover:underline" to={`/sales/orders/${o.id}`}>{o.so_no}</Link> }, { label: "Date", sortKey: "order_date", sortValue: (o) => o.order_date, render: (o) => formatDate(o.order_date) }, { label: "Status", render: (o) => <StatusBadge value={o.status} /> }, { label: "Total", align: "right", sortKey: "total", sortValue: (o) => o.total, render: (o) => inr(o.total) }]} />
          </DrawerSection>
        )}
        <DrawerSection title="Advance ledger">
          <MiniTable rows={s.ledger} empty="No advance taken" columns={[
            { label: "When", render: (l) => <span>{formatDateTime(l.created_at)}<span className="block text-xs text-muted-foreground">{l.entry_no}</span></span> },
            { label: "What", render: (l) => <span><StatusBadge value={l.kind} label={l.kind === "applied" ? "Used on a bill" : undefined} />{(l.purpose || l.bill_no || l.note) && <span className="block text-xs text-muted-foreground">{l.purpose ?? l.bill_no ?? l.note}</span>}</span> },
            { label: "Where / how", render: (l) => <span>{l.location_name ?? "—"}<span className="block text-xs text-muted-foreground">{l.method}{l.reference ? ` · ${l.reference}` : ""}</span></span> },
            { label: "Amount", align: "right", render: (l) => <span className={l.kind === "deposit" ? "text-success" : "text-destructive"}>{l.kind === "deposit" ? "+" : "−"}{inr(l.amount)}</span> },
            { label: "Balance", align: "right", render: (l) => inr(l.balance) },
          ]} />
        </DrawerSection>
        <DrawerSection title="Bills">
          <MiniTable rows={s.bills} defaultSort={null} empty="No bills yet" columns={[{ label: "Bill", sortKey: "bill_no", sortValue: (b) => b.bill_no, render: (b) => <a className="font-medium text-primary hover:underline" href={`/print/pos-bills/${b.id}`} target="_blank" rel="noreferrer">{b.bill_no}</a> }, { label: "Date", sortKey: "billed_at", sortValue: (b) => b.billed_at, render: (b) => formatDate(b.billed_at) }, { label: "Class then", render: (b) => b.class_name ?? "—" }, { label: "Where", render: (b) => b.location_name }, { label: "From advance", align: "right", render: (b) => b.advance_amount ? inr(b.advance_amount) : "—" }, { label: "Total", align: "right", sortKey: "net_amount", sortValue: (b) => b.net_amount, render: (b) => inr(b.net_amount) }]} />
        </DrawerSection>
        {s.class_moves.length > 0 && (
          <DrawerSection title="Class history" aside>
            <MiniTable rows={s.class_moves} defaultSort={null} columns={[{ label: "Season", render: (m) => m.season ?? "—" }, { label: "From", render: (m) => m.from_class ?? "—" }, { label: "To", render: (m) => m.to_class ?? "Left" },
              { label: "How", render: (m) => ({ moved_up: "Moved up", corrected: "Corrected", left: "Left / passed out" } as Record<string, string>)[m.how] ?? m.how }, { label: "By", sortKey: "created_at", sortValue: (m) => m.created_at, render: (m) => <span>{m.by_name ?? "—"}<span className="block text-xs text-muted-foreground">{formatDateTime(m.created_at)}</span></span> }]} />
          </DrawerSection>
        )}
      </>}
      {s && dlg && <MoneyDialog kind={dlg} student={s} onClose={() => setDlg(null)} onDone={done} />}
    </RecordDrawer>
  );
}

interface PromoRow { id: number; student_code: string; name: string; gender: string | null; admission_no: string | null; class_name: string | null; class_season: string | null; done: boolean; proposed: string | null; passes_out: boolean; unknown: boolean }

/** Move a school's students up a class for the new season: class + 1 proposed, changed where it differs, class 12 passes out. */
function PromotionDialog({ schoolId, onClose, onDone }: { schoolId: number | null; onClose: () => void; onDone: () => void }) {
  const [school, setSchool] = useState<number | null>(schoolId);
  const [season, setSeason] = useState("");
  const data = useFetch<{ season: string; current_season: string; rows: PromoRow[]; counts: { students: number; done: number; passing_out: number } }>(school ? "/students/promotion" : null, { school_id: school, season: season || undefined });
  const [edits, setEdits] = useState<Record<number, { class_name?: string; leaves?: boolean }>>({});
  const rows = (data.data?.rows ?? []).filter((r) => !r.done);
  const missing = rows.filter((r) => !edits[r.id]?.leaves && !(edits[r.id]?.class_name ?? r.proposed) && !r.passes_out).length;
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="Move up a class" size="2xl" submitLabel={`Save classes for ${data.data?.season ?? "the season"}`}
      description="Each student's likely class next season is proposed (class + 1). Change any that differ — a student kept back, a new section — or mark those who left. Old bills keep the class they were sold in."
      disabled={!school || !rows.length || missing > 0}
      onSubmit={async () => {
        const r = await api.post("/students/promotion", { school_id: school, season: data.data?.season, rows: rows.map((x) => ({ id: x.id, class_name: edits[x.id]?.class_name || null, leaves: edits[x.id]?.leaves ?? x.passes_out })) });
        onDone();
        return r;
      }}>
      <FieldGroup cols={2}>
        <Field label="School" required><SchoolSelect value={school} onChange={(v) => { setSchool(v); setEdits({}); }} placeholder="Choose school" /></Field>
        <Field label="Season" hint={data.data ? `This season: ${data.data.current_season}` : undefined}><Input className="max-w-[10rem]" value={season || data.data?.season || ""} onChange={(e) => setSeason(e.target.value)} placeholder="2027-28" /></Field>
      </FieldGroup>
      {data.data && <p className="text-sm text-muted-foreground">{data.data.counts.students} students · {data.data.counts.done} already in {data.data.season} · {data.data.counts.passing_out} passing out{missing > 0 ? ` · ${missing} need a class typed` : ""}</p>}
      <div className="max-h-[50vh] overflow-auto rounded-lg border">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-muted text-xs text-muted-foreground"><tr><th className="px-3 py-2 text-left">Student</th><th className="px-3 py-2 text-left">Class now</th><th className="px-3 py-2 text-left">Next season</th><th className="px-3 py-2 text-center">Left / passed out</th></tr></thead>
          <tbody>
            {rows.map((r) => {
              const e = edits[r.id] ?? {};
              const leaves = e.leaves ?? r.passes_out;
              return (
                <tr key={r.id} className="border-t">
                  <td className="px-3 py-1.5"><strong>{r.name}</strong><span className="block text-xs text-muted-foreground">{[r.student_code, r.admission_no].filter(Boolean).join(" · ")}</span></td>
                  <td className="px-3 py-1.5">{r.class_name ?? "—"}</td>
                  <td className="px-3 py-1.5"><Input className={`h-8 w-28 ${!leaves && !(e.class_name ?? r.proposed) ? "border-warning/35" : ""}`} disabled={leaves} aria-label={`Next class of ${r.name}`}
                    value={leaves ? "" : e.class_name ?? r.proposed ?? ""} placeholder={leaves ? "—" : "Class"} onChange={(ev) => setEdits({ ...edits, [r.id]: { ...e, class_name: ev.target.value } })} /></td>
                  <td className="px-3 py-1.5 text-center"><Checkbox aria-label={`${r.name} left`} checked={leaves} onCheckedChange={(v) => setEdits({ ...edits, [r.id]: { ...e, leaves: !!v } })} /></td>
                </tr>
              );
            })}
            {school && !data.loading && !rows.length && <tr><td colSpan={4} className="px-3 py-6 text-center text-muted-foreground">{data.data?.rows.length ? `Every student is already in ${data.data.season}.` : "No students on file for this school."}</td></tr>}
          </tbody>
        </table>
      </div>
    </FormDialog>
  );
}

const MONEY_PLACES: LocationType[] = ["shop", "stall", "warehouse"];

/** Take an advance, or ask for a refund (which waits for an approver). */
export function MoneyDialog({ kind, student, locationId, onClose, onDone }: { kind: "deposit" | "refund"; student: StudentDetail; locationId?: number | null; onClose: () => void; onDone: () => void }) {
  const { stockLocations } = useReference();
  const { user } = useAuth();
  // Only a place the Location box offers: one outside its list would be booked while the box looks empty.
  const mineFirst = stockLocations.find((l) => MONEY_PLACES.includes(l.type) && (user?.all_locations || (user?.locations ?? []).some((m) => m.id === l.id)))?.id ?? null;
  const [amount, setAmount] = useState(kind === "refund" ? String(student.balance) : "");
  const [method, setMethod] = useState<"cash" | "upi" | "bank">("cash");
  const [ref, setRef] = useState("");
  const [order, setOrder] = useState("");
  const [text, setText] = useState("");
  const [loc, setLoc] = useState<number | null>(locationId ?? mineFirst);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={kind === "deposit" ? `Advance from ${student.name}` : `Refund to ${student.name}`} confirmSubmit={{ title: (kind === "deposit" ? `Advance from ${student.name}` : `Refund to ${student.name}`) + "?", body: "The entered advance or refund request will be recorded for this customer.", confirmLabel: kind === "deposit" ? "Take advance" : "Send for approval" }} size="md"
      submitLabel={kind === "deposit" ? "Take advance" : "Send for approval"} disabled={!(Number(amount) > 0) || !loc || (kind === "refund" && !text.trim())}
      description={kind === "refund" ? "The refund is paid after approval." : undefined}
      summary={<FormSummary rows={[
        { label: "Current advance", value: inr(student.balance) },
        { label: kind === "deposit" ? "Amount received" : "Refund requested", value: inr(Number(amount || 0)), strong: true },
      ]} />}
      onSubmit={async ({ idempotencyKey }) => {
        const r = kind === "deposit"
          ? await api.post(`/students/${student.id}/advances`, { amount, method, reference: ref || null, purpose: text || null, location_id: loc }, { idempotencyKey })
          : await api.post(`/students/${student.id}/refund-request`, { amount, method, reason: text, location_id: loc, sales_order_id: order ? Number(order) : null, reference: method === "cash" ? null : ref.trim() || null }, { idempotencyKey });
        onDone();
        return r;
      }}>
      <FieldGroup title={kind === "deposit" ? "Payment details" : "Refund details"}>
        <Field label="Amount" required><MoneyInput autoFocus value={amount} onChange={setAmount} /></Field>
        <Field label="Location" required><LocationSelect value={loc} onChange={setLoc} types={MONEY_PLACES} mine /></Field>
        <Field label="Mode"><SegmentedControl value={method} onChange={setMethod} options={[{ value: "cash", label: "Cash" }, { value: "upi", label: "UPI" }, { value: "bank", label: "Bank" }]} /></Field>
        {method !== "cash" && <Field label={kind === "refund" ? "Payment reference" : "Reference"} required={kind === "deposit" && method === "bank"}><Input maxLength={60} value={ref} onChange={(e) => setRef(e.target.value)} /></Field>}
        {kind === "refund" && <>
          <Field label="Sales order">
            <PagedRecordCombobox<StudentDetail["orders"][number]> path={`/students/${student.id}/orders`} value={order} onChange={setOrder}
              placeholder="Choose an order" emptyOption={{ value: "", label: "No order" }}
              toOption={(row) => ({ value: String(row.id), label: row.so_no, meta: formatDate(row.order_date) })} />
          </Field>
          <Field label="Reason" className="sm:col-span-2" required><Textarea rows={2} maxLength={255} value={text} onChange={(e) => setText(e.target.value)} placeholder="Admission cancelled" /></Field>
        </>}
      </FieldGroup>
      {kind === "deposit" && <FieldGroup title="More details" cols={1} collapsible>
        <Field label="For"><Textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="2 sets, size 32" /></Field>
      </FieldGroup>}
    </FormDialog>
  );
}

/** MD-07 customer / student form — the list's New / Edit, and "+ New student" in a student picker (same fields). */
export function StudentForm({ start, onClose, onDone }: { start: Partial<StudentRow>; onClose: () => void; onDone: (id: number) => void }) {
  const { schools } = useReference();
  const [f, setF] = useState<Partial<StudentRow>>(start);
  const set = <K extends keyof StudentRow>(k: K, v: StudentRow[K] | null) => setF({ ...f, [k]: v });
  const kind = f.kind ?? "student";
  const owner = kind === "student" ? !!f.school_id : kind === "corporate" ? !!f.party_id : !!f.phone?.trim();
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={f.id ? `Edit ${f.name}` : "New customer"} size="lg" submitLabel={f.id ? "Save" : "Add"} disabled={!owner || !f.name?.trim()}
      summary={<FormSummary rows={[
        { label: "Type", value: KIND_LABEL[kind] },
        ...(kind === "student" ? [{ label: "School", value: schools.find((school) => school.id === f.school_id)?.name ?? f.school_name ?? "—" }] : []),
        ...(kind === "corporate" ? [{ label: "Client", value: f.client_name ?? "—" }] : []),
      ]} />}
      onSubmit={async () => {
        const body = { kind, school_id: kind === "student" ? f.school_id : null, party_id: kind === "corporate" ? f.party_id : null, name: f.name, admission_no: f.admission_no || null, dhobi_no: f.dhobi_no || null,
          loyalty_card_no: f.loyalty_card_no || null,
          gender: f.gender ?? null, class_name: f.class_name || null, section: f.section || null, department: f.department || null, designation: f.designation || null,
          parent_name: f.parent_name || null, phone: f.phone || null, notes: f.notes || null, is_active: f.is_active ?? true, ...(f.id ? { version: f.version } : {}) };
        const r = f.id ? await api.put<{ id: number }>(`/students/${f.id}`, body) : await api.post<{ id: number }>("/students", body);
        onDone(r.data.id);
        return r;
      }}>
      <FieldGroup title="Customer details" icon={Contact}>
        {!f.id && <Field label="Customer type" className="sm:col-span-2"><SegmentedControl value={kind} onChange={(k) => setF({ ...f, kind: k })} options={[{ value: "student", label: "Student", icon: GraduationCap }, { value: "corporate", label: "Corporate staff", icon: Building2 }, { value: "regular", label: "Regular customer", icon: Contact }]} /></Field>}
        {kind === "student" && <Field label="School" required><SchoolSelect value={f.school_id ?? null} onChange={(v) => set("school_id", v)} placeholder="Choose school" /></Field>}
        {kind === "corporate" && <Field label="Corporate client" required><PartyPicker role="institution" value={f.party_id ?? null} selectedLabel={f.client_name} onChange={(p) => setF({ ...f, party_id: p?.id ?? null, client_name: p?.name ?? null })} placeholder="Search client…" /></Field>}
        <Field label={kind === "student" ? "Student name" : "Name"} required><Input autoFocus value={f.name ?? ""} onChange={(e) => set("name", e.target.value)} /></Field>
        {kind === "regular" && <Field label="Mobile" required><PhoneInput value={f.phone ?? ""} onChange={(v) => set("phone", v)} /></Field>}
      </FieldGroup>
      <FieldGroup title="More details" collapsible>
        <Field label="Gender"><SegmentedControl value={f.gender ?? null} onChange={(g) => set("gender", g)} options={[{ value: "male", label: kind === "student" ? "Boy" : "Male" }, { value: "female", label: kind === "student" ? "Girl" : "Female" }]} /></Field>
        {kind === "student" && <div className="grid grid-cols-2 gap-3">
          <Field label="Class"><Input className="max-w-[10rem]" value={f.class_name ?? ""} onChange={(e) => set("class_name", e.target.value)} placeholder="6" /></Field>
          <Field label="Section"><Input className="max-w-[10rem]" value={f.section ?? ""} onChange={(e) => set("section", e.target.value.toUpperCase())} placeholder="B" /></Field>
        </div>}
        {kind === "corporate" && <>
          <Field label="Department"><Input value={f.department ?? ""} onChange={(e) => set("department", e.target.value)} /></Field>
          <Field label="Designation"><Input value={f.designation ?? ""} onChange={(e) => set("designation", e.target.value)} /></Field>
        </>}
        {kind !== "regular" && <Field label={kind === "student" ? "Parent's mobile" : "Mobile"}><PhoneInput value={f.phone ?? ""} onChange={(v) => set("phone", v)} /></Field>}
        {kind !== "regular" && <Field label={kind === "student" ? "Student ID (school's admission no.)" : "Employee ID"}><Input className="max-w-xs" value={f.admission_no ?? ""} onChange={(e) => set("admission_no", e.target.value)} /></Field>}
        {kind === "student" && <>
          <Field label="Dhobi no."><Input className="max-w-[10rem]" value={f.dhobi_no ?? ""} onChange={(e) => set("dhobi_no", e.target.value)} /></Field>
          <Field label="Parent's name"><Input value={f.parent_name ?? ""} onChange={(e) => set("parent_name", e.target.value)} /></Field>
        </>}
        <Field label="Loyalty card no."><Input className="max-w-[12rem]" maxLength={40} value={f.loyalty_card_no ?? ""} onChange={(e) => set("loyalty_card_no", e.target.value)} /></Field>
        <Field label="Notes" className="sm:col-span-2"><Textarea rows={2} maxLength={255} value={f.notes ?? ""} onChange={(e) => set("notes", e.target.value)} /></Field>
        {f.id && <Field label="Status"><SegmentedControl value={(f.is_active ?? true) ? "active" : "inactive"} onChange={(v) => set("is_active", v === "active")} options={[{ value: "active", label: "Active" }, { value: "inactive", label: "Passed out / inactive" }]} /></Field>}
      </FieldGroup>
    </FormDialog>
  );
}
