import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { FileSpreadsheet, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { TabbedList } from "@/components/erp/Screen";
import { DrawerSection, RecordDrawer } from "@/components/erp/RecordDrawer";
import { RecordRoute } from "@/components/erp/recordSurface";
import { NextStepBanner } from "@/components/erp/NextStepBanner";
import { ListExport } from "@/components/list/ListExport";
import { ListShell } from "@/components/list/ListShell";
import { ListTabs } from "@/components/list/ListTabs";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useAuth } from "@/contexts/AuthContext";
import { useRecord } from "@/hooks/useRecord";
import { useServerList } from "@/hooks/useServerList";
import { api, listFetcher } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { confirmAction } from "@/lib/confirm";
import { formatDate, formatDateTime, inr } from "@/lib/format";
import { uploadStatus, type UploadRow } from "./Uploads";

interface Detail extends UploadRow { applied_before: string | null; can_undo: boolean }
interface Row { id: number; row_no: number; kind: string; user_ref: string; name: string; note: string; customer_id: number | null; skip: boolean; unpaid: boolean; /** Recharged now, and paid with a bill before. */ paid_before: boolean; phone: string; plan: string; amount: number | null; plan_end: string | null; address: string }
const TABS = [["new", "New"], ["recharged", "Recharged"], ["changed", "Changed"], ["expired", "Expired"], ["not_matched", "Not matched"], ["check", "To check"], ["missing", "Not in the file"]] as const;
const WILL = ["new", "recharged", "changed"];

/** The preview of one file, with Apply, and undo afterwards. */
export default function UploadPage() {
  const id = Number(useParams().id);
  const { canEdit } = useAuth();
  const { data: u, loading, error, setData } = useRecord<Detail>("/admin/uploads", id);
  const [busy, setBusy] = useState(false);
  const edit = canEdit("daily_upload");
  const changes = u ? WILL.reduce((n, k) => n + (u.counts[k] ?? 0), 0) : 0;
  const act = async (what: "apply" | "undo") => {
    if (what === "undo" && !(await confirmAction({ title: "Undo this upload?", body: "What it changed is put back. Rows that somebody has worked on since stay as they are.", confirmLabel: "Undo upload", destructive: true }))) return;
    setBusy(true);
    try { const r = await api.post<Detail>(`/admin/uploads/${id}/${what}`); setData(r.data); toast.success(r.message); } catch (e) { toast.error(errorMessage(e)); }
    setBusy(false);
  };
  return (
    <RecordRoute backTo="/daily-upload" backLabel="Daily upload">
      <RecordDrawer open onOpenChange={() => undefined} loading={loading && !u} error={error} icon={FileSpreadsheet} title={u ? `${u.service} upload` : "Upload"} eyebrow={u && formatDateTime(u.created_at)} badge={u && <StatusBadge {...uploadStatus(u.status)} />} subtitle={u?.file_name}
        actions={u && edit && <>{u.status === "applied" && u.can_undo && <Button variant="outline" disabled={busy} onClick={() => void act("undo")}><RotateCcw className="h-4 w-4" /> Undo</Button>}{u.status === "preview" && <Button disabled={busy} onClick={() => void act("apply")}>Apply</Button>}</>}
        figures={u ? [
          { label: "New", value: u.counts.new ?? 0, sub: "Not in our list yet" }, { label: "Recharged", value: u.counts.recharged ?? 0, sub: "Later end date" }, { label: "Changed", value: u.counts.changed ?? 0, sub: "Mobile, plan, address" },
          { label: "To check", value: (u.counts.check ?? 0) + (u.counts.not_matched ?? 0) + (u.counts.missing ?? 0), sub: "Nothing is changed for these", tone: "warn" },
        ] : undefined}
        next={u?.status === "preview" && edit ? <NextStepBanner step={{ title: "Nothing is changed yet", detail: u.applied_before ? `This same file was applied on ${formatDateTime(u.applied_before)}.` : changes ? `Look through the rows, then press Apply. ${changes} rows will change something.` : "This file has nothing new.", action: null }} action={<Button size="sm" disabled={busy} onClick={() => void act("apply")}>Apply</Button>} /> : undefined}>
        {u && <DrawerSection title={u.status === "preview" ? "What will change" : "Rows of the file"} aside={false} flush><Rows key={u.status} u={u} edit={edit && u.status === "preview"} /></DrawerSection>}
        {u && u.status !== "preview" && <p className="text-sm text-muted-foreground">Applied on {formatDateTime(u.applied_at)} by {u.applied_by}.{u.undone_at && ` Undone on ${formatDateTime(u.undone_at)} by ${u.undone_by}.`} {(u.counts.same ?? 0) > 0 && `${u.counts.same} rows were the same as here.`}</p>}
      </RecordDrawer>
    </RecordRoute>
  );
}

function Rows({ u, edit }: { u: Detail; edit: boolean }) {
  const navigate = useNavigate();
  const first = TABS.find(([k]) => (u.counts[k] ?? 0) > 0)?.[0] ?? "new";
  const [fetcher] = useState(() => listFetcher<Row>(`/admin/uploads/${u.id}/rows`));
  const list = useServerList(fetcher, { defaultSort: "row", filterKeys: ["kind"], tabKeys: ["kind"], defaultFilters: { kind: first }, byService: false });
  const save = async (r: Row, body: object) => { try { await api.put(`/admin/uploads/${u.id}/rows/${r.id}`, body); list.reload(); } catch (e) { toast.error(errorMessage(e)); } };
  const kind = list.filters.kind;
  return (
    <TabbedList>
      <ListTabs ariaLabel="Rows" value={kind} onValueChange={(v) => list.setFilter("kind", v)} tabs={TABS.map(([value, label]) => ({ value, label, count: u.counts[value] ?? 0 }))}
        action={<ListExport list={list} spec={{ key: `upload-${kind}`, title: "Upload rows", columns: [["row", "Row", (r) => r.row_no || ""], ["ref", "User ID", (r) => r.user_ref], ["name", "Name", (r) => r.name], ["phone", "Mobile", (r) => r.phone], ["end", "Plan ends", (r) => formatDate(r.plan_end)], ["note", "What", (r) => r.note]] }} />} />
      <ListShell list={list} searchPlaceholder="User ID or name…" itemLabel="rows" empty="No rows of this kind" rowLabel={(r) => r.user_ref || `Row ${r.row_no}`} rowClassName={(r) => (r.skip ? "opacity-50" : "")}
        rowActions={edit && WILL.includes(kind) ? (r) => <><DropdownMenuItem onSelect={() => void save(r, { skip: !r.skip })}>{r.skip ? "Take it in again" : "Leave this row out"}</DropdownMenuItem>{r.kind === "recharged" && !r.paid_before && <DropdownMenuItem onSelect={() => void save(r, { unpaid: !r.unpaid })}>{r.unpaid ? "The customer paid online" : "Still to be collected"}</DropdownMenuItem>}</> : undefined}
        onRowClick={(r) => { if (r.customer_id) navigate(`/customers/${r.customer_id}`); }}
        columns={[
          { key: "ref", label: "User ID", sortKey: "user_ref", render: (r) => <><span className="font-medium text-foreground">{r.user_ref || "—"}</span>{r.row_no > 0 && <small className="block text-xs text-muted-foreground">Row {r.row_no}</small>}</> },
          { key: "name", label: "Name", sortKey: "name", render: (r) => <>{r.name || "—"}{r.phone && <small className="block text-xs text-muted-foreground">{r.phone}</small>}</> },
          { key: "note", label: "What", render: (r) => <span className={r.skip ? "line-through" : ""}>{r.note}</span> },
          { key: "plan", label: "Plan", minor: true, render: (r) => <>{r.plan || "—"}{r.amount !== null && <small className="block text-xs text-muted-foreground">{inr(r.amount)}</small>}</> }, { key: "end", label: "Plan ends in the file", minor: true, render: (r) => formatDate(r.plan_end) },
        ]} />
    </TabbedList>
  );
}
