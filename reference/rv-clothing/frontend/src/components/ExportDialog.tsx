import { useEffect, useMemo, useRef, useState } from "react";
import { Bookmark, FileSpreadsheet, FileText, GripVertical, Loader2, Lock, Save, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  deleteTemplate,
  downloadProtectedXlsx,
  downloadXlsx,
  initialColumnKeys,
  loadTemplates,
  saveColumnChoice,
  saveTemplate,
  type ExportColumn,
  type ExportTemplate,
  type WorkbookOptions,
} from "@/lib/exportCsv";
import { cn } from "@/lib/utils";
import { DateRangeInput } from "@/components/forms";
import { Field } from "@/components/raymond/Field";

/** A date typed into From/To, as the yyyy-mm-dd an <input type="date"> gives. */
function dayOf(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const s = String(value).trim();
  return s.length >= 10 ? s.slice(0, 10) : "";
}

/**
 * Pick the columns (and optionally a date range), then export as Excel (the owner: no CSV).
 * Every list shares this, so "Export" means the same thing everywhere.
 *
 * A paginated list MUST pass `fetchAll` (e.g. `useServerList().fetchAll`) —
 * exporting only the 25 rows on screen produces a file that looks complete
 * and is not.
 */
export function ExportDialog<T>({
  open,
  onOpenChange,
  reportKey,
  title,
  filename,
  columns,
  rows,
  fetchAll,
  totalRows,
  footerRows,
  dateRange,
  heading,
  description,
  closeLabel = "Cancel",
  onColumnsChange,
  initialKeys,
  onPdf,
  onExported,
  onSaveColumns,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  /** Stable id for remembering this report's column choice. */
  reportKey: string;
  title: string;
  /** Without an extension — .xlsx is added. */
  filename: string;
  columns: Array<ExportColumn<T>>;
  /** The rows currently on screen. Used only when `fetchAll` is absent. */
  rows: T[];
  /** Every row matching the current filters, ignoring paging. */
  fetchAll?: () => Promise<T[]>;
  /** Total matching rows, for the count shown before exporting. */
  totalRows?: number;
  footerRows?: (rows: T[], columns: Array<ExportColumn<T>>) => WorkbookOptions["footerRows"];
  /** Turns on the From/To range, and says which date it filters. */
  dateRange?: { label: string; value: (row: T) => string | number | null | undefined };
  heading?: string;
  description?: string;
  closeLabel?: string;
  /** Called as the ticks change, so a report can show the same columns on screen. */
  onColumnsChange?: (keys: string[]) => void;
  /** Start from these columns (e.g. a report's columns saved on the server) instead of this browser's last choice. */
  initialKeys?: string[] | null;
  /** Offers PDF beside Excel: the caller builds it from the chosen columns (Reports). */
  onPdf?: (keys: string[], password: string | null) => Promise<void>;
  /** After a successful export, with the columns used — a report saves them for this login. */
  onExported?: (keys: string[]) => void | Promise<void>;
  /** Save pressed: the caller keeps the columns too (a report saves them on the server). */
  onSaveColumns?: (keys: string[]) => void | Promise<void>;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [exporting, setExporting] = useState<"xlsx" | "pdf" | null>(null);
  const [saving, setSaving] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [templates, setTemplates] = useState<ExportTemplate[]>([]);
  const [naming, setNaming] = useState(false);
  const [templateName, setName] = useState("");
  // Protecting the file. Off by default: a password nobody needs is one
  // somebody forgets. Held only here — a saved export password would be a leak.
  const [protect, setProtect] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");

  const matching = totalRows ?? rows.length;

  useEffect(() => {
    if (!open) return;
    const seeded = (initialKeys ?? []).filter((k) => columns.some((c) => c.key === k));
    setSelected(seeded.length ? seeded : initialColumnKeys(reportKey, columns));
    setFrom("");
    setTo("");
    setTemplates(loadTemplates(reportKey));
    setNaming(false);
    setName("");
    setProtect(false); setPassword(""); setConfirm("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, reportKey]);

  const onColumnsChangeRef = useRef(onColumnsChange);
  onColumnsChangeRef.current = onColumnsChange;

  useEffect(() => {
    if (!open) return;
    onColumnsChangeRef.current?.(selected);
  }, [open, selected]);

  const byKey = useMemo(() => new Map(columns.map((c) => [c.key, c])), [columns]);

  const ordered = useMemo(() => {
    const chosen = selected.map((k) => byKey.get(k)).filter(Boolean) as Array<ExportColumn<T>>;
    const rest = columns.filter((c) => !selected.includes(c.key));
    return [...chosen, ...rest];
  }, [selected, columns, byKey]);

  const toggle = (key: string) =>
    setSelected((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));

  const move = (fromKey: string, toKey: string) => {
    if (fromKey === toKey) return;
    setSelected((prev) => {
      const list = prev.includes(fromKey) ? [...prev] : [...prev, fromKey];
      const a = list.indexOf(fromKey);
      const b = list.indexOf(toKey);
      if (a < 0 || b < 0) return prev;
      list.splice(b, 0, list.splice(a, 1)[0]);
      return list;
    });
  };

  const narrow = (data: T[]): T[] => {
    if (!dateRange || (!from && !to)) return data;
    return data.filter((row) => {
      const day = dayOf(dateRange.value(row));
      if (!day) return false;
      if (from && day < from) return false;
      if (to && day > to) return false;
      return true;
    });
  };

  useEffect(() => {
    if (open || selected.length === 0) return;
    saveColumnChoice(reportKey, selected);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const commitTemplate = () => {
    const name = templateName.trim();
    if (!name) return;
    setTemplates(saveTemplate(reportKey, name, selected));
    setNaming(false);
    setName("");
    toast.success(`Saved “${name}”`);
  };

  const doExport = async (format: "xlsx" | "pdf") => {
    if (selected.length === 0) {
      toast.error("Pick at least one column");
      return;
    }
    if (from && to && from > to) {
      toast.error("The From date is after the To date");
      return;
    }
    const chosen = selected.map((k) => byKey.get(k)).filter(Boolean) as Array<ExportColumn<T>>;

    if (protect) {
      if (password.length < 4) { toast.error("A password of at least 4 characters"); return; }
      if (password !== confirm) { toast.error("The two passwords do not match"); return; }
    }
    setExporting(format);
    try {
      if (format === "pdf" && onPdf) {
        await onPdf(selected, protect ? password : null);
        saveColumnChoice(reportKey, selected);
        await onExported?.(selected);
        onOpenChange(false);
        toast.success("PDF exported" + (protect ? " — it will ask for the password" : ""));
        return;
      }
      const data = narrow(fetchAll ? await fetchAll() : rows);
      if (data.length === 0) {
        toast.error(from || to ? "No rows in that date range" : "Nothing to export");
        return;
      }
      saveColumnChoice(reportKey, selected);
      const options = footerRows ? { footerRows: footerRows(data, chosen) } : undefined;
      if (protect) await downloadProtectedXlsx(filename, title, chosen, data, password, options);
      else downloadXlsx(filename, title, chosen, data, options);
      await onExported?.(selected);
      onOpenChange(false);
      toast.success(`${data.length.toLocaleString("en-IN")} row${data.length === 1 ? "" : "s"} exported`
        + (protect ? " — the file will ask for the password" : ""));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Export failed");
    } finally {
      setExporting(null);
    }
  };

  /** Keep these columns, in this order, for the next export — without exporting now. */
  const saveColumns = async () => {
    if (selected.length === 0) { toast.error("Pick at least one column"); return; }
    setSaving(true);
    try {
      saveColumnChoice(reportKey, selected);
      await onSaveColumns?.(selected);
      toast.success(`${selected.length} column${selected.length === 1 ? "" : "s"} saved — ticked like this next time`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the columns");
    } finally {
      setSaving(false);
    }
  };

  const ranged = !!(dateRange && (from || to));
  const busy = exporting !== null;
  const blocked = selected.length === 0 || matching === 0;
  // Typed twice and agreeing: there is no recovering a file from a mistyped password.
  const passwordReady = password.length >= 4 && password === confirm;

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!busy) onOpenChange(v);
      }}
    >
      <DialogContent className="max-w-2xl max-h-[90vh] flex flex-col gap-0 overflow-y-hidden p-0">
        <DialogHeader className="shrink-0 px-6 pb-4 pt-6">
          <DialogTitle>{heading ?? `Export ${title}`}</DialogTitle>
          <DialogDescription>
            {description ?? `Choose the columns${dateRange ? " and range" : ""} to export.`}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-1">
          {templates.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-muted-foreground">Templates</span>
              {templates.map((template) => {
                const applied = template.keys.join("|") === selected.join("|");
                return (
                  <span
                    key={template.name}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full border py-0.5 pl-2.5 pr-1 text-xs transition-colors",
                      applied
                        ? "border-primary/30 bg-primary/10 text-primary"
                        : "border-border bg-muted/40 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <button
                      type="button"
                      className="cursor-pointer font-medium hover:text-primary"
                      onClick={() => setSelected(template.keys.filter((k) => byKey.has(k)))}
                    >
                      {template.name}
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete the ${template.name} template`}
                      className="cursor-pointer rounded-full p-0.5 hover:bg-destructive/10 hover:text-destructive"
                      onClick={() => setTemplates(deleteTemplate(reportKey, template.name))}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                );
              })}
            </div>
          )}

          <div className="flex items-center justify-between">
            <Label className="text-sm font-medium text-foreground">Columns</Label>
            <div className="flex gap-1">
              <Button type="button" variant="outline" size="sm" onClick={() => setSelected(columns.map((c) => c.key))}>
                Select all
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={() => setSelected([])}>
                Clear all
              </Button>
            </div>
          </div>

          <div className="shrink-0 max-h-72 overflow-y-auto rounded-lg border p-1">
            <div className="grid gap-0.5 sm:grid-cols-2">
              {ordered.map((col) => {
                const on = selected.includes(col.key);
                const pos = selected.indexOf(col.key);
                return (
                  <div
                    key={col.key}
                    draggable
                    onDragStart={() => setDragKey(col.key)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => {
                      if (dragKey) move(dragKey, col.key);
                      setDragKey(null);
                    }}
                    onDragEnd={() => setDragKey(null)}
                    className={cn(
                      "group flex items-center gap-2 rounded-md px-2 py-1.5 transition-colors hover:bg-muted/50",
                      dragKey === col.key && "opacity-50",
                    )}
                  >
                    <GripVertical className="h-3.5 w-3.5 shrink-0 cursor-grab text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                    <Checkbox id={`col-${col.key}`} checked={on} onCheckedChange={() => toggle(col.key)} />
                    <label
                      htmlFor={`col-${col.key}`}
                      className={cn(
                        "min-w-0 flex-1 cursor-pointer break-words text-sm leading-snug",
                        on ? "text-card-foreground" : "text-muted-foreground",
                      )}
                    >
                      {col.label}
                    </label>
                    {on && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">#{pos + 1}</span>}
                  </div>
                );
              })}
            </div>
          </div>

          {naming ? (
            <div className="flex items-center gap-2">
              <Input
                autoFocus
                data-own-enter=""
                aria-label="Name for this set of columns"
                value={templateName}
                onChange={(event) => setName(event.target.value)}
                placeholder="Name this set of columns — “For the accountant”"
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    commitTemplate();
                  }
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setNaming(false);
                    setName("");
                  }
                }}
              />
              <Button type="button" size="sm" onClick={commitTemplate} disabled={!templateName.trim()}>
                Save
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setNaming(false);
                  setName("");
                }}
              >
                Cancel
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              disabled={selected.length === 0}
              onClick={() => setNaming(true)}
            >
              <Bookmark className="h-4 w-4" /> Save these {selected.length} columns as a template
            </Button>
          )}

          {dateRange && (
            <Field label="Dates">
              <DateRangeInput from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t); }} />
            </Field>
          )}

          <p className="text-sm text-muted-foreground">
            {ranged ? "Up to " : ""}
            <span className="font-medium">{matching.toLocaleString("en-IN")}</span> row{matching === 1 ? "" : "s"} will be
            exported · {selected.length} column{selected.length === 1 ? "" : "s"}
            {ranged && dateRange ? `, by ${dateRange.label.toLowerCase()}` : ""}.
          </p>

          <p className="pb-2 text-xs text-muted-foreground">
            {onPdf ? "Excel keeps numbers as numbers; PDF is ready to print or send. Both carry the totals row."
              : "An .xlsx workbook with typed cells, so dates and long numbers survive intact."}
          </p>

          {/* Protection. The Excel file is truly encrypted — AES-256, the scheme
              Excel's own "Encrypt with Password" writes — so Excel asks for the password before
              showing a cell. */}
          <div className="mb-2 space-y-3 rounded-lg border p-3">
            <label className="flex cursor-pointer items-start gap-3">
              <Checkbox checked={protect} onCheckedChange={(v) => setProtect(v === true)} disabled={busy} className="mt-0.5" />
              <span>
                <span className="text-sm font-medium text-card-foreground">Protect this export with a password</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  {onPdf ? "The Excel or PDF file asks for the password before it opens."
                    : "Encrypts the Excel file itself with AES-256 — Excel asks for the password before it opens the workbook."}
                </span>
              </span>
            </label>
            {protect && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="exp-pw" className="text-xs">Password</Label>
                  <Input id="exp-pw" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} disabled={busy} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="exp-pw2" className="text-xs">Repeat it</Label>
                  <Input id="exp-pw2" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} disabled={busy}
                    className={cn(confirm && confirm !== password && "border-destructive")} />
                  {confirm && confirm !== password && <p className="text-xs text-destructive">These do not match.</p>}
                </div>
                <p className="text-xs text-muted-foreground sm:col-span-2">
                  At least 4 characters. Nothing here remembers it — send it to the person separately from the file.
                </p>
              </div>
            )}
          </div>
        </div>

        <DialogFooter className="shrink-0 flex-wrap gap-2 border-t px-6 py-4">
          <Button type="button" variant="outline" className="sm:mr-auto" onClick={() => void saveColumns()} disabled={busy || saving || selected.length === 0}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save columns
          </Button>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {closeLabel}
          </Button>
          {onPdf && (
            <Button type="button" variant="outline" onClick={() => doExport("pdf")} disabled={busy || blocked || (protect && !passwordReady)}>
              {exporting === "pdf" ? <><Loader2 className="h-4 w-4 animate-spin" /> Preparing…</> : <><FileText className="h-4 w-4" /> PDF</>}
            </Button>
          )}
          <Button type="button" onClick={() => doExport("xlsx")} disabled={busy || blocked || (protect && !passwordReady)}>
            {exporting === "xlsx" ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" /> {protect ? "Encrypting…" : "Exporting…"}
              </>
            ) : protect ? (
              <>
                <Lock className="h-4 w-4" /> Protected Excel
              </>
            ) : (
              <>
                <FileSpreadsheet className="h-4 w-4" /> Excel
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
