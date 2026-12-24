import { useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AlertTriangle, ChevronLeft, ChevronRight, Database, DatabaseBackup, Download, FileSpreadsheet, FileUp, History, Link2, Loader2, ShieldAlert, Upload } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { ListTabs } from "@/components/raymond/ListTabs";
import { MiniTable } from "@/components/erp/MiniTable";
import { Panel } from "@/components/erp/Panel";
import { ChoiceChips, SwitchRow } from "@/components/forms";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { apiBlob, newIdempotencyKey } from "@/lib/api/client";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { formatDate, formatDateTime, inr } from "@/lib/format";
import { cn } from "@/lib/utils";

interface Column { key: string; label: string; required: boolean; help: string | null; example: string | null }
interface Entity { key: string; label: string; description: string; columns: Column[] }
interface OtherImport { label: string; url: string; description: string }
interface Job { id: number; entity: string; file_name: string | null; total_rows: number; created_rows: number; updated_rows: number; skipped_rows: number; error_rows: number; user_name: string | null; created_at: string }
export interface ImportChange { field: string; from: unknown; to: unknown; label?: string; type?: string }
interface PreviewRow {
  row: number;
  action: "create" | "update" | "skip" | "error";
  name: string | null;
  match: string | null;
  errors: string[] | Record<string, string>;
  changes: (ImportChange | string)[] | Record<string, unknown> | null;
  note: string | null;
}
interface Preview { entity: string; total: number; summary: { create: number; update: number; skip: number; error: number }; rows: PreviewRow[] }
interface Backup { id: number; file_name: string; size_bytes: number; table_count: number; row_count: number; user_name: string | null; created_at: string; status?: string }
interface BackupScope {
  format: string;
  database_only: boolean;
  includes: string[];
  excludes_rows: string[];
  not_included: string[];
  uploads_count: number;
  uploads_bytes: number;
  has_logo: boolean;
  encrypted_secrets_present: boolean;
  retention_days_recommended: number;
}

const PREVIEW_PAGE_SIZE = 50;

const MONEY_FIELDS = new Set([
  "credit_limit", "opening_balance", "rate", "rate_per_pc", "base_rate",
  "standard_cost", "monthly_salary", "daily_rate", "overtime_rate",
]);
const PCT_FIELDS = new Set(["tds_rate", "commission_pct", "discount_cap", "wastage_pct"]);
const DATE_FIELDS = new Set(["opening_as_of", "valid_from", "valid_to", "effective_from", "joining_date"]);
const BOOL_FIELDS = new Set(["is_active", "active", "is_salesperson", "tracks_stock", "pos_enabled", "tax_included", "wastage_included"]);

/** Splits CSV text into rows of cells: quoted cells, doubled quotes, commas and line breaks inside quotes. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ""));
}
const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const kb = (b: number) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

const errorList = (v: string[] | Record<string, string> | null | undefined): string[] =>
  !v ? [] : Array.isArray(v) ? v.map(String) : Object.entries(v).map(([k, x]) => `${k}: ${String(x)}`);

/** Format an individual import preview value by field semantics (GA4C-13). */
// eslint-disable-next-line react-refresh/only-export-components
export function formatImportFieldValue(field: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (BOOL_FIELDS.has(field)) {
    const s = String(value).toLowerCase();
    if (s === "1" || s === "true" || s === "yes") return "Yes";
    if (s === "0" || s === "false" || s === "no") return "No";
  }
  if (MONEY_FIELDS.has(field) && Number.isFinite(Number(value))) return inr(Number(value));
  if (PCT_FIELDS.has(field) && Number.isFinite(Number(value))) return `${Number(value)}%`;
  if (DATE_FIELDS.has(field) && typeof value === "string") return formatDate(value);
  if (typeof value === "number") return value.toLocaleString("en-IN");
  return String(value);
}

/** Normalize API changes array into typed {field, from, to} objects without ever producing [object Object]. */
// eslint-disable-next-line react-refresh/only-export-components
export function normalizeChanges(changes: PreviewRow["changes"]): ImportChange[] {
  if (!changes) return [];
  if (Array.isArray(changes)) {
    return changes.map((c) => {
      if (typeof c === "string") return { field: "change", from: null, to: c };
      if (c && typeof c === "object" && "field" in c) {
        return { field: String(c.field), from: c.from ?? null, to: c.to ?? null, label: c.label };
      }
      return { field: "change", from: null, to: JSON.stringify(c) };
    });
  }
  return Object.entries(changes).map(([k, v]) => ({ field: k, from: null, to: v }));
}

const DEFAULT_OTHER_IMPORTS: OtherImport[] = [
  { label: "Opening stock", url: "/inventory/opening", description: "The stock and cost you start with, for each location." },
  { label: "Opening balances", url: "/accounts/statements", description: "What customers owe and what you owe suppliers." },
  { label: "Items & Variants", url: "/inventory/items", description: "Items have their own import page." },
  { label: "Setup Checklist", url: "/settings/setup", description: "What to fill in before you start: shops, manufacturing, schools and website." },
];

/** ST-06 Data Import & Backup — bulk master CSV import with full field-diff preview + honest SQL database backup. */
export default function DataTools() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") ?? (can("data.import") ? "import" : "backup");
  return (
    <Screen code="ST-06" title="Data Import & Backup" subtitle="Load many records from a file, or save a copy of your data" description="You see every change before it is saved. The backup is a copy of the database only.">
      <ListTabs ariaLabel="Data" value={tab} onValueChange={(t) => setParams({ tab: t }, { replace: true })} tabs={[...(can("data.import") ? [{ value: "import", label: "Import" }] : []), ...(can("data.backup") ? [{ value: "backup", label: "Backup" }] : [])]} />
      {tab === "import" && can("data.import") && <ImportTab />}
      {tab === "backup" && can("data.backup") && <BackupTab />}
    </Screen>
  );
}

function ImportTab() {
  const { data, reload } = useFetch<{ entities: Entity[]; max_rows: number; jobs: Job[]; other_imports?: OtherImport[] }>("/imports");
  const [entityKey, setEntityKey] = useState<string>("parties");
  const [file, setFile] = useState<{ name: string; rows: Record<string, string>[]; unknown: string[] } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [actionFilter, setActionFilter] = useState<"actionable" | "all" | "create" | "update" | "error" | "skip">("actionable");
  const [page, setPage] = useState(1);
  const [skipErrors, setSkipErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const key = useRef(newIdempotencyKey());
  const input = useRef<HTMLInputElement>(null);
  const entity = data?.entities.find((e) => e.key === entityKey) ?? data?.entities[0];
  const reset = () => { setFile(null); setPreview(null); setPage(1); setActionFilter("actionable"); key.current = newIdempotencyKey(); };

  const template = () => {
    if (!entity) return;
    const csv = [entity.columns.map((c) => c.label).join(","), entity.columns.map((c) => csvCell(c.example ?? "")).join(",")].join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a"); a.href = url; a.download = `${entity.key}-template.csv`; a.click(); URL.revokeObjectURL(url);
  };
  const read = async (f: File | undefined) => {
    if (!f || !entity) return;
    const grid = parseCsv(await f.text());
    if (grid.length < 2) { toast.error("The file needs a header row and at least one row"); return; }
    const norm = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    // Headings of files made before the labels changed still work: "Wastage %" is "Waste %" now.
    const byName = new Map<string, string>([["wastage", "wastage_pct"]].filter(([, key]) => entity.columns.some((c) => c.key === key)) as [string, string][]);
    entity.columns.forEach((c) => { byName.set(norm(c.key), c.key); byName.set(norm(c.label), c.key); });
    const head = grid[0].map((h) => byName.get(norm(h)) ?? null);
    const unknown = grid[0].filter((_, i) => !head[i]).map((h) => h.trim()).filter(Boolean);
    const rows = grid.slice(1).map((r) => Object.fromEntries(head.map((k, i) => [k, (r[i] ?? "").trim()]).filter(([k]) => k)) as Record<string, string>);
    if (data && rows.length > data.max_rows) { toast.error(`At most ${data.max_rows} rows at a time — split the file`); return; }
    const missing = entity.columns.filter((c) => c.required && !head.includes(c.key)).map((c) => c.label);
    if (missing.length) { toast.error(`The file has no column for: ${missing.join(", ")}. Start from the template.`); return; }
    setFile({ name: f.name, rows, unknown });
    setPreview(null);
    setPage(1);
    setActionFilter("actionable");
    key.current = newIdempotencyKey();
    setBusy(true);
    try { const r = await api.post<Preview>(`/imports/${entity.key}/preview`, { rows }); setPreview(r.data); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const commit = async () => {
    if (!file || !entity || !preview) return;
    const ok = await confirmAction({
      title: `Import ${preview.summary.create + preview.summary.update} rows into ${entity.label}?`,
      body: `${preview.summary.create} new record(s) and ${preview.summary.update} update(s) will be applied.`,
      confirmLabel: "Import now",
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await api.post<{ created: number; updated: number; skipped: number; errors: number }>(`/imports/${entity.key}/commit`, { rows: file.rows, file_name: file.name, skip_errors: skipErrors }, { idempotencyKey: key.current });
      toast.success(r.message ?? `Imported: ${r.data.created} added, ${r.data.updated} updated`);
      reset();
      void reload();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };

  const s = preview?.summary;
  const blocked = !!s && s.error > 0 && !skipErrors;

  const filteredRows = useMemo(() => {
    if (!preview) return [];
    if (actionFilter === "all") return preview.rows;
    if (actionFilter === "actionable") return preview.rows.filter((r) => r.action !== "skip");
    return preview.rows.filter((r) => r.action === actionFilter);
  }, [preview, actionFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PREVIEW_PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = useMemo(() => {
    const start = (safePage - 1) * PREVIEW_PAGE_SIZE;
    return filteredRows.slice(start, start + PREVIEW_PAGE_SIZE);
  }, [filteredRows, safePage]);

  const colLabels = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of entity?.columns ?? []) m.set(c.key, c.label);
    return m;
  }, [entity]);

  const otherImports = data?.other_imports ?? DEFAULT_OTHER_IMPORTS;

  return (
    <div className="space-y-5">
      <div className="grid items-start gap-5 lg:grid-cols-[2fr_1fr]">
        <Panel title="Import from a file" icon={FileSpreadsheet}>
          <p className="text-sm font-semibold">1. What are you importing?</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {(data?.entities ?? []).map((e) => (
              <button
                key={e.key}
                type="button"
                aria-pressed={entityKey === e.key}
                onClick={() => { setEntityKey(e.key); reset(); }}
                className={cn(
                  "cursor-pointer rounded-lg border px-3 py-2 text-left text-sm transition-colors",
                  entityKey === e.key
                    ? "border-primary bg-primary/10 font-semibold text-foreground ring-1 ring-primary"
                    : "border-input bg-card hover:border-primary/50 hover:bg-muted/60",
                )}
              >
                {e.label}
                <span className="block text-xs font-normal text-muted-foreground">{e.description}</span>
              </button>
            ))}
          </div>
          <p className="text-sm font-semibold">2. Fill the template</p>
          <Button size="sm" variant="outline" onClick={template} disabled={!entity}><Download className="h-4 w-4" /> Download the template (CSV)</Button>
          {entity && <p className="text-xs text-muted-foreground">Columns: {entity.columns.map((c) => `${c.label}${c.required ? "*" : ""}`).join(", ")}. Existing records are matched and updated, not doubled; blank cells never erase stored values.</p>}
          <p className="text-sm font-semibold">3. Choose the file</p>
          <Button size="sm" onClick={() => input.current?.click()} disabled={!entity || busy}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileUp className="h-4 w-4" />} Choose CSV file</Button>
          <input ref={input} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => { void read(e.target.files?.[0]); e.target.value = ""; }} />
          <p className="text-xs text-muted-foreground">From Excel: File → Save as → CSV. Up to {data?.max_rows ?? 0} rows at a time.</p>
        </Panel>
        <Panel title="Other things to load" icon={Link2}><div className="space-y-2 text-sm">
          {otherImports.map((o) => (
            <p key={o.url}>
              <Link className="font-medium text-primary hover:underline" to={o.url}>{o.label}</Link> — <span className="text-muted-foreground">{o.description}</span>
            </p>
          ))}
        </div></Panel>
      </div>

      {file && preview && s && (
        <Panel title="Check before you import" icon={Upload}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm"><strong>{file.name}</strong> · {preview.total} rows: <span className="text-success">{s.create} new</span>, <span className="text-primary">{s.update} to update</span>, {s.skip} unchanged, <span className={s.error ? "font-semibold text-destructive" : ""}>{s.error} with problems</span></p>
            <div className="flex flex-wrap items-center gap-3">
              {s.error > 0 && <SwitchRow label="Skip the rows with problems" checked={skipErrors} onChange={setSkipErrors} />}
              <Button variant="outline" onClick={reset}>Cancel</Button>
              <Button onClick={commit} disabled={busy || blocked || s.create + s.update === 0}><Upload className="h-4 w-4" /> Import {s.create + s.update} rows</Button>
            </div>
          </div>
          {file.unknown.length > 0 && <p className="text-xs text-warning">Columns not used: {file.unknown.join(", ")}</p>}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <ChoiceChips
              ariaLabel="Filter preview rows"
              value={actionFilter}
              onChange={(v) => { setActionFilter(v as typeof actionFilter); setPage(1); }}
              options={[
                { value: "actionable", label: `Changes & problems (${s.create + s.update + s.error})` },
                { value: "all", label: `All (${preview.total})` },
                { value: "create", label: `Add (${s.create})` },
                { value: "update", label: `Update (${s.update})` },
                { value: "error", label: `Problems (${s.error})` },
                { value: "skip", label: `Unchanged (${s.skip})` },
              ]}
            />
            {filteredRows.length > PREVIEW_PAGE_SIZE && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span>
                  Showing {(safePage - 1) * PREVIEW_PAGE_SIZE + 1}–{Math.min(safePage * PREVIEW_PAGE_SIZE, filteredRows.length)} of {filteredRows.length}
                </span>
                <Button size="sm" variant="outline" disabled={safePage <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} aria-label="Previous preview page"><ChevronLeft className="h-3.5 w-3.5" /></Button>
                <span>Page {safePage} / {totalPages}</span>
                <Button size="sm" variant="outline" disabled={safePage >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))} aria-label="Next preview page"><ChevronRight className="h-3.5 w-3.5" /></Button>
              </div>
            )}
          </div>

          <MiniTable rows={pageRows} empty="No rows in this filter." columns={[
            { label: "Row", render: (r) => r.row },
            { label: "Name", render: (r) => r.name || "—" },
            { label: "Will", render: (r) => <StatusBadge value={r.action === "create" ? "new" : r.action === "update" ? "updated" : r.action === "error" ? "failed" : "unchanged"} label={{ create: "Add", update: "Update", error: "Problem", skip: "No change" }[r.action]} /> },
            {
              label: "Field changes / details",
              render: (r) => {
                if (r.action === "error") {
                  return <span className="text-xs text-destructive">{errorList(r.errors).join("; ")}</span>;
                }
                const changes = normalizeChanges(r.changes);
                return (
                  <div className="space-y-1 text-xs">
                    {r.match && <span className="inline-block rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">matched by {r.match}</span>}
                    {changes.length > 0 && (
                      <ul className="flex flex-wrap gap-x-3 gap-y-1">
                        {changes.map((c, idx) => {
                          const label = c.label ?? colLabels.get(c.field) ?? c.field.replace(/_/g, " ");
                          const fromStr = formatImportFieldValue(c.field, c.from);
                          const toStr = formatImportFieldValue(c.field, c.to);
                          return (
                            <li key={`${c.field}-${idx}`}>
                              <span className="font-medium text-foreground">{label}:</span>{" "}
                              {r.action === "update" ? (
                                <>
                                  <span className="text-muted-foreground line-through">{fromStr}</span>{" "}
                                  <span className="text-muted-foreground">→</span>{" "}
                                  <span className="font-medium text-foreground">{toStr}</span>
                                </>
                              ) : (
                                <span className="text-foreground">{toStr}</span>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {r.note && <p className="text-muted-foreground">{r.note}</p>}
                  </div>
                );
              },
            },
          ]} />
        </Panel>
      )}
      <Panel title="Recent imports" icon={History}>
        <MiniTable rows={data?.jobs ?? []} defaultSort="created_at" defaultDir="desc" empty="No imports yet." columns={[
          { label: "When", sortKey: "created_at", render: (j) => formatDateTime(j.created_at) }, { label: "What", render: (j) => `${j.entity}${j.file_name ? ` · ${j.file_name}` : ""}` },
          { label: "Rows", align: "right", render: (j) => j.total_rows }, { label: "Added", align: "right", render: (j) => j.created_rows }, { label: "Updated", align: "right", render: (j) => j.updated_rows },
          { label: "Problems", align: "right", render: (j) => (j.error_rows ? <span className="text-destructive">{j.error_rows}</span> : 0) }, { label: "By", render: (j) => j.user_name ?? "—" }]} />
      </Panel>
    </div>
  );
}

function BackupTab() {
  const { data, reload } = useFetch<{ backups: Backup[]; min_gap_minutes: number; scope?: BackupScope }>("/backup/log");
  const [busy, setBusy] = useState(false);
  const scope = data?.scope;
  const download = async () => {
    setBusy(true);
    try {
      const blob = await apiBlob("/backup/download");
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a"); a.href = url; a.download = `rv-erp-backup-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.sql.gz`; a.click(); URL.revokeObjectURL(url);
      toast.success("Database SQL backup downloaded — store it off this machine alongside your uploads and server key backup");
      void reload();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-5">
      <Panel><div className="flex flex-wrap items-center gap-4">
        <DatabaseBackup className="h-10 w-10 text-primary" />
        <div className="min-w-0 flex-1 basis-60 text-sm">
          <p className="font-semibold">Download database backup (SQL)</p>
          <p className="text-muted-foreground">
            Downloads every database table and business record as one compressed <code className="rounded bg-muted px-1">.sql.gz</code> file
            (sign-in and other short-lived system data are left out). It brings back records only — not uploaded files or the server's encryption keys.
            At most one download every {data?.min_gap_minutes ?? 10} minutes.
          </p>
        </div>
        <Button onClick={download} disabled={busy}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} {busy ? "Preparing…" : "Download database backup"}</Button>
      </div></Panel>

      <div className="grid items-start gap-5 md:grid-cols-2">
        <Panel title="Not included in the SQL download" icon={AlertTriangle} className="border-warning/40">
          <ul className="space-y-2 text-sm">
            <li>
              • <strong>Uploaded files &amp; photos:</strong>{" "}
              {scope ? `${scope.uploads_count.toLocaleString("en-IN")} file(s) (${kb(scope.uploads_bytes)})` : "Stored on disk"} under{" "}
              <code className="rounded bg-muted px-1">backend/storage/uploads/</code>.
            </li>
            <li>
              • <strong>Business logo:</strong>{" "}
              {scope ? (scope.has_logo ? "Active logo stored on disk" : "No logo uploaded") : "Stored on disk"} under{" "}
              <code className="rounded bg-muted px-1">backend/storage/uploads/branding/</code>.
            </li>
            <li>
              • <strong>Server encryption key configuration:</strong>{" "}
              Keep a secure offline copy of your server settings and encryption keys.
            </li>
          </ul>
        </Panel>
        <section aria-labelledby="backup-recovery-title">
          <Panel title={<span id="backup-recovery-title">Full recovery checklist</span>} icon={ShieldAlert}>
          <ol className="list-decimal space-y-2 pl-4 text-sm text-muted-foreground">
            <li>Import the <code className="rounded bg-muted px-1">.sql.gz</code> dump into a clean MySQL / MariaDB database.</li>
            <li>Restore the <code className="rounded bg-muted px-1">backend/storage/uploads/</code> folder (including <code className="rounded bg-muted px-1">branding/</code>) from your host file backup.</li>
            <li>
              Restore the server settings and encryption keys in your secure host configuration.
              {scope && <span className="block">{scope.encrypted_secrets_present
                ? "Encrypted credentials are saved in the database."
                : "No encrypted credentials are saved in the database."}</span>}
            </li>
            <li>Verify by rehearsing a restore into a scratch database and signing in; retain backups for at least {scope?.retention_days_recommended ?? 30} days off-server.</li>
          </ol>
          </Panel>
        </section>
      </div>

      <Panel title="Recent database backups" icon={Database}>
        <MiniTable rows={data?.backups ?? []} defaultSort="created_at" defaultDir="desc" empty="No backup has been downloaded yet." columns={[
          { label: "When", sortKey: "created_at", render: (b) => formatDateTime(b.created_at) }, { label: "File", render: (b) => <span className="font-mono text-xs">{b.file_name}</span> },
          { label: "Size", align: "right", render: (b) => (b.size_bytes ? kb(b.size_bytes) : "—") }, { label: "Tables", align: "right", render: (b) => b.table_count || "—" },
          { label: "Rows", align: "right", render: (b) => (b.row_count ? b.row_count.toLocaleString("en-IN") : "—") }, { label: "By", render: (b) => b.user_name ?? "—" },
          ...(data?.backups.some((b) => b.status) ? [{ label: "Status", render: (b: Backup) => (b.status ? <StatusBadge value={b.status} /> : "") }] : []),
        ]} />
      </Panel>
    </div>
  );
}
