import { Link } from "react-router-dom";
import { Upload } from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { ListShell } from "@/components/list/ListShell";
import { NativeSelect } from "@/components/list/Field";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useServerList } from "@/hooks/useServerList";
import { listFetcher } from "@/lib/api/admin";
import { formatDate, formatDateTime, todayIso } from "@/lib/format";
import { SERVICES, type ServiceName } from "@/lib/service";

export interface UploadRow { id: number; service: ServiceName; file_name: string; status: "preview" | "applied" | "undone"; row_count: number; counts: Record<string, number>; created_at: string; created_by: string | null; applied_at: string | null; applied_by: string | null; undone_at: string | null; undone_by: string | null }
const fetchUploads = listFetcher<UploadRow, { last: Record<string, string> }>("/admin/uploads");
export const uploadStatus = (s: UploadRow["status"]) => ({ preview: { value: "pending", label: "Not applied" }, applied: { value: "applied", label: "Applied" }, undone: { value: "undone", label: "Undone" } })[s];

/** Every portal file that was brought in, newest first. */
export default function Uploads() {
  const { canEdit } = useAuth();
  const list = useServerList(fetchUploads, { defaultSort: "number", defaultDir: "desc", filterKeys: ["status"] });
  const last = list.summary?.last ?? {};
  return (
    <Screen code="CU-04" title="Daily upload" description="Bring in the Excel file of a provider's portal. You see what will change first, and every upload can be undone."
      actions={canEdit("daily_upload") && <Button asChild><Link to="/daily-upload/new"><Upload className="h-4 w-4" /> Upload file</Link></Button>}>
      <ul aria-label="Last upload of each service" className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {SERVICES.map((s) => { const today = last[s]?.slice(0, 10) === todayIso(); return (
          <li key={s} className="rounded-xl border bg-card p-3.5"><p className="text-sm font-medium">{s}</p><p className={today ? "mt-1 text-sm text-success" : "mt-1 text-sm text-warning"}>{last[s] ? (today ? "Uploaded today" : `Last on ${formatDate(last[s])}`) : "Not uploaded yet"}</p></li>); })}
      </ul>
      <ListShell list={list} rowHref={(u) => `/daily-upload/${u.id}`} itemLabel="uploads" empty="No file uploaded yet" rowLabel={(u) => u.file_name}
        mainFilter={<NativeSelect aria-label="Status" value={list.filters.status} onChange={(v) => list.setFilter("status", v)} placeholder="All" options={[{ value: "preview", label: "Not applied" }, { value: "applied", label: "Applied" }, { value: "undone", label: "Undone" }]} />}
        columns={[
          { key: "file", label: "File", render: (u) => <><span className="font-medium text-foreground">{u.service}</span><small className="block break-all text-xs text-muted-foreground">{u.file_name}</small></> },
          { key: "when", label: "Uploaded", sortKey: "number", render: (u) => <>{formatDateTime(u.created_at)}<small className="block text-xs text-muted-foreground">{u.created_by}</small></> }, { key: "rows", label: "Rows", align: "right", render: (u) => u.row_count },
          { key: "new", label: "New", align: "right", render: (u) => u.counts.new ?? 0 }, { key: "recharged", label: "Recharged", align: "right", render: (u) => u.counts.recharged ?? 0 }, { key: "changed", label: "Changed", align: "right", render: (u) => u.counts.changed ?? 0 },
          { key: "check", label: "To check", align: "right", render: (u) => (u.counts.check ?? 0) + (u.counts.not_matched ?? 0) + (u.counts.missing ?? 0) }, { key: "status", label: "Status", render: (u) => <StatusBadge {...uploadStatus(u.status)} /> },
        ]} />
    </Screen>
  );
}
