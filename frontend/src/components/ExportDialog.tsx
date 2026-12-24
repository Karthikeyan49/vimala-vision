import { useEffect, useMemo, useRef, useState } from "react";
import { Bookmark, FileSpreadsheet, FileText, GripVertical, Loader2, Lock, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  deleteTemplate, downloadCsv, downloadProtectedPdf, downloadProtectedXlsx, downloadXlsx,
  initialColumnKeys, loadTemplates, saveColumnChoice, saveTemplate, toCsv,
  type ExportColumn, type ExportTemplate,
} from "@/lib/exportCsv";
import { cn } from "@/lib/utils";

/** A date typed into From/To, as the yyyy-mm-dd an <input type="date"> gives. */
function dayOf(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  // Accepts "2026-08-05 14:30:00", "2026-08-05T14:30:00Z" and a bare date.
  const s = String(value).trim();
  return s.length >= 10 ? s.slice(0, 10) : "";
}

/**
 * Pick the columns and the range, then export as CSV or Excel.
 *
 * Every report and list in the app shares this, so "Export" means the same thing
 * everywhere and a new report gets a working export by declaring its columns.
 *
 * Order is part of the choice, not just which columns. A report that opens in
 * Excel with the technician's name in column G is one somebody has to rearrange
 * by hand before they can send it on, every month — so the ticked columns lead
 * the list in their chosen order, and any of them can be dragged.
 */
export function ExportDialog<T>({
  open, onOpenChange, reportKey, title, filename, columns, rows, fetchAll, totalRows, dateRange,
  heading, description, closeLabel = "Cancel", onColumnsChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  /** Stable id for remembering this report's column choice. */
  reportKey: string;
  title: string;
  /** Without an extension — .csv or .xlsx is added. */
  filename: string;
  columns: Array<ExportColumn<T>>;
  /** The rows currently on screen. Used only when `fetchAll` is absent. */
  rows: T[];
  /**
   * Every row matching the current filters, ignoring paging.
   *
   * Once a list page is paginated, `rows` is a 25-row window, and exporting it
   * produces a file that looks complete and is not — the worst kind of bug,
   * because nothing fails. A paginated page MUST pass this; the dialog then
   * fetches the full set at export time and never touches `rows`.
   */
  fetchAll?: () => Promise<T[]>;
  /** Total matching rows, for the count shown before exporting. */
  totalRows?: number;
  /**
   * Turns on the From/To range, and says which date it filters.
   *
   * Filtered here rather than through the API, because only some of these lists
   * take a date on the server and a range that worked on three pages out of six
   * is worse than none. The rows are already in hand by then — `fetchAll` has
   * returned everything matching the filters — so the answer is the same either
   * way.
   */
  dateRange?: { label: string; value: (row: T) => string | number | null | undefined };
  /** Replaces "Export {title}" — for a caller where the dialog is not only an export. */
  heading?: string;
  /** Replaces the line under the heading. */
  description?: string;
  /** "Cancel" reads wrong where the choice has already been applied behind the dialog. */
  closeLabel?: string;
  /**
   * Called as the ticks change, so the caller can show the same columns on
   * screen that the file will contain.
   *
   * Reports uses this: "Customise" and "Export" were two different ideas of what
   * this report is, and the one you could see was not the one you got. With this
   * they are the same choice — the table behind the dialog narrows as you untick,
   * so the file is a copy of what you were looking at.
   */
  onColumnsChange?: (keys: string[]) => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [dragKey, setDragKey]   = useState<string | null>(null);
  const [exporting, setExporting] = useState<"csv" | "xlsx" | "pdf" | null>(null);
  /**
   * Protecting the file.
   *
   * Off by default, because most exports are ordinary and a password nobody
   * needs is a password somebody forgets. Held here rather than remembered
   * anywhere — a saved export password is not a feature, it is a leak.
   */
  const [protect, setProtect] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm]   = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo]     = useState("");
  const [templates, setTemplates] = useState<ExportTemplate[]>([]);
  /** The name box, shown only once "Save as template" is clicked. */
  const [naming, setNaming]       = useState(false);
  const [templateName, setName]   = useState("");

  const matching = totalRows ?? rows.length;

  useEffect(() => {
    if (!open) return;
    setSelected(initialColumnKeys(reportKey, columns));
    // The range is about one export, not a preference — it starts clear.
    setFrom(""); setTo("");
    setTemplates(loadTemplates(reportKey));
    setNaming(false); setName("");
    setProtect(false); setPassword(""); setConfirm("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, reportKey]);

  // Kept in a ref so the effect below depends on the selection alone. The
  // caller passes a fresh function every render, and in the dependency list it
  // would fire on every keystroke anywhere on the page.
  const onColumnsChangeRef = useRef(onColumnsChange);
  onColumnsChangeRef.current = onColumnsChange;

  useEffect(() => {
    if (!open) return;
    onColumnsChangeRef.current?.(selected);
  }, [open, selected]);

  const byKey = useMemo(() => new Map(columns.map((c) => [c.key, c])), [columns]);

  // Chosen columns first in their chosen order, then the rest for ticking.
  const ordered = useMemo(() => {
    const chosen = selected.map((k) => byKey.get(k)).filter(Boolean) as Array<ExportColumn<T>>;
    const rest   = columns.filter((c) => !selected.includes(c.key));
    return [...chosen, ...rest];
  }, [selected, columns, byKey]);

  const toggle = (key: string) =>
    setSelected((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));

  const move = (from_: string, to_: string) => {
    if (from_ === to_) return;
    setSelected((prev) => {
      // Dropping an unticked column onto the list ticks it where it landed,
      // which is what dragging it there plainly means.
      const list = prev.includes(from_) ? [...prev] : [...prev, from_];
      const a = list.indexOf(from_);
      const b = list.indexOf(to_);
      if (a < 0 || b < 0) return prev;
      list.splice(b, 0, list.splice(a, 1)[0]);
      return list;
    });
  };

  /** The date range, if one is set. Everything matching it is exported. */
  const narrow = (data: T[]): T[] => {
    let out = data;
    if (dateRange && (from || to)) {
      out = out.filter((row) => {
        const day = dayOf(dateRange.value(row));
        if (!day) return false;
        if (from && day < from) return false;
        if (to && day > to) return false;
        return true;
      });
    }
    return out;
  };

  useEffect(() => {
    // Remember the choice when the dialog closes, not only when a file is
    // written. Where the columns also drive the table, somebody can customise a
    // report and never export it, and that choice has to survive the visit.
    if (open || selected.length === 0) return;
    saveColumnChoice(reportKey, selected);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const commitTemplate = () => {
    const name = templateName.trim();
    if (!name) return;
    // Order matters as much as membership, so the template keeps `selected`
    // exactly as it stands rather than a set of keys.
    setTemplates(saveTemplate(reportKey, name, selected));
    setNaming(false);
    setName("");
    toast.success(`Saved “${name}”`);
  };

  const doExport = async (format: "csv" | "xlsx" | "pdf") => {
    if (selected.length === 0) { toast.error("Pick at least one column"); return; }
    if (from && to && from > to) { toast.error("The From date is after the To date"); return; }
    if (protect) {
      // Checked here rather than only by `disabled`, because the same handler
      // is what a keyboard Enter reaches.
      if (format === "csv") { toast.error("A CSV cannot be protected. Export it as Excel or PDF."); return; }
      if (password.length < 4) { toast.error("A password of at least 4 characters"); return; }
      if (password !== confirm) { toast.error("The two passwords do not match"); return; }
    }

    const chosen = selected.map((k) => byKey.get(k)).filter(Boolean) as Array<ExportColumn<T>>;

    setExporting(format);
    try {
      const data = narrow(fetchAll ? await fetchAll() : rows);
      if (data.length === 0) {
        toast.error(from || to ? "No rows in that date range" : "Nothing to export");
        return;
      }
      saveColumnChoice(reportKey, selected);
      if (format === "csv")            downloadCsv(filename, toCsv(chosen, data));
      else if (format === "pdf")       await downloadProtectedPdf(filename, title, chosen, data, password);
      else if (protect)                await downloadProtectedXlsx(filename, title, chosen, data, password);
      else                             downloadXlsx(filename, title, chosen, data);
      onOpenChange(false);
      toast.success(
        `${data.length.toLocaleString("en-IN")} row${data.length === 1 ? "" : "s"} exported`
        + (format !== "csv" && protect ? " — the file will ask for the password" : ""),
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Export failed");
    } finally {
      setExporting(null);
    }
  };

  // With a range set the exact count is only known once the rows are in hand,
  // so the line says "up to" rather than inventing a number.
  const ranged  = !!(dateRange && (from || to));
  const busy    = exporting !== null;
  const blocked = selected.length === 0 || matching === 0;
  // Both boxes filled and agreeing. There is no recovering a file from a
  // mistyped password, so it is typed twice before either button will go.
  const passwordReady = password.length >= 4 && password === confirm;

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!busy) onOpenChange(v); }}>
      {/* The title and the export buttons are pinned; only the middle scrolls.

          The panel's own scrolling is what a dialog here normally uses, and for
          a dialog this tall it puts the Export buttons below the fold — you
          scroll past twenty-four column names to reach the button you came for,
          and the heading that says which report this is has gone too. Padding
          moves onto the three sections so the scrolling one can run edge to
          edge. */}
      <DialogContent className="max-w-2xl max-h-[90vh] flex flex-col gap-0 overflow-y-hidden p-0">
        <DialogHeader className="shrink-0 px-6 pb-4 pt-6">
          <DialogTitle>{heading ?? `Export ${title}`}</DialogTitle>
          <DialogDescription>
            {description ?? `Choose the columns${dateRange ? " and range" : ""} to export.`}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-1">

        {/* Saved sets of columns. The same list is exported three different ways
            by three different people, and re-ticking twenty boxes each time is
            how "just send me everything" starts. */}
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
                    className="font-medium"
                    // Only the columns this report still declares: one dropped
                    // from the code must not come back out of a saved template.
                    onClick={() => setSelected(template.keys.filter((k) => byKey.has(k)))}
                  >
                    {template.name}
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete the ${template.name} template`}
                    className="rounded-full p-0.5 hover:bg-destructive/10 hover:text-destructive"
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
            <Button type="button" variant="ghost" size="sm"
                    onClick={() => setSelected(columns.map((c) => c.key))}>
              Select all
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setSelected([])}>
              Clear all
            </Button>
          </div>
        </div>

        {/* Two across, because a report of twenty-odd columns in one column is a
            scroll with no shape to it. Reading order — left to right, then down
            — is the order they are written to the file.

            `shrink-0` is load-bearing. The panel is a flex column, and this box
            is the only child that can shrink — `overflow-y-auto` makes its
            minimum height nothing at all. So every row the dialog gained below
            came out of this list: it was down to two and a half visible columns
            on a laptop, and ticking "protect with a password" squeezed it again
            as the password fields appeared. It keeps its height now and the
            panel scrolls instead, which is what the panel is already built to
            do. */}
        <div className="shrink-0 max-h-72 overflow-y-auto rounded-lg border p-1">
          <div className="grid gap-0.5 sm:grid-cols-2">
            {ordered.map((col) => {
              const on  = selected.includes(col.key);
              const pos = selected.indexOf(col.key);
              return (
                <div
                  key={col.key}
                  draggable
                  onDragStart={() => setDragKey(col.key)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => { if (dragKey) move(dragKey, col.key); setDragKey(null); }}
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
                      "min-w-0 flex-1 cursor-pointer truncate text-sm",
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
              value={templateName}
              onChange={(event) => setName(event.target.value)}
              placeholder="Name this set of columns — “For the accountant”"
              onKeyDown={(event) => {
                if (event.key === "Enter") { event.preventDefault(); commitTemplate(); }
                if (event.key === "Escape") { event.preventDefault(); setNaming(false); setName(""); }
              }}
            />
            <Button type="button" size="sm" onClick={commitTemplate} disabled={!templateName.trim()}>Save</Button>
            <Button type="button" size="sm" variant="ghost"
                    onClick={() => { setNaming(false); setName(""); }}>Cancel</Button>
          </div>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="self-start px-0 text-muted-foreground hover:text-foreground"
            disabled={selected.length === 0}
            onClick={() => setNaming(true)}
          >
            <Bookmark className="h-4 w-4" /> Save these {selected.length} columns as a template
          </Button>
        )}

        {dateRange && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="export-from" className="text-sm text-muted-foreground">From</Label>
              <Input id="export-from" type="date" value={from} max={to || undefined}
                     onChange={(e) => setFrom(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="export-to" className="text-sm text-muted-foreground">To</Label>
              <Input id="export-to" type="date" value={to} min={from || undefined}
                     onChange={(e) => setTo(e.target.value)} />
            </div>
          </div>
        )}

        {/* Said before the file is opened, so nobody discovers the size of it
            in Excel. Everything matching goes — the range is the only thing
            that narrows an export now. */}
        <p className="text-sm text-muted-foreground">
          {ranged ? "Up to " : ""}
          <span className="font-medium">{matching.toLocaleString("en-IN")}</span>
          {" "}row{matching === 1 ? "" : "s"} will be exported · {selected.length} column{selected.length === 1 ? "" : "s"}
          {ranged ? `, by ${dateRange!.label.toLowerCase()}` : ""}.
        </p>

        <p className="text-xs text-muted-foreground">
          <span className="font-medium text-card-foreground">CSV</span> is plain text that opens anywhere.{" "}
          <span className="font-medium text-card-foreground">Excel</span> is an .xlsx workbook with typed cells,
          so dates and long numbers survive intact.
        </p>

        {/* Protection, and the plain truth about what it covers.

            The Excel file is genuinely encrypted — AES-256, the same scheme
            Excel's own "Encrypt with Password" writes — so Excel, LibreOffice
            and Numbers all ask for the password before showing a cell, and
            there is nothing to read without it. (SheetJS cannot do this: its
            community build accepts a `password` option on write and silently
            ignores it, returning an ordinary zip. `officeCrypto.ts` does the
            encryption instead, which is why the promise on this checkbox is one
            the file actually keeps.)

            A CSV is a text file and there is no such thing as an encrypted one,
            so that button goes quiet rather than handing over a plain file
            under a heading that says "protected". */}
        <div className="rounded-lg border p-3 space-y-3">
          <label className="flex items-start gap-3 cursor-pointer">
            <Checkbox checked={protect} onCheckedChange={(v) => setProtect(v === true)}
                      disabled={busy} className="mt-0.5" />
            <span>
              <span className="text-sm font-medium text-card-foreground">
                Protect this export with a password
              </span>
              <span className="block text-xs text-muted-foreground mt-0.5">
                Encrypts the file itself with AES-256. Excel asks for the
                password before it will open the workbook, and so does the PDF.
                A CSV is plain text and cannot be encrypted, so that button is
                off while this is on.
              </span>
            </span>
          </label>

          {protect && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="exp-pw" className="text-xs">Password</Label>
                <Input id="exp-pw" type="password" autoComplete="new-password"
                       value={password} onChange={(e) => setPassword(e.target.value)}
                       disabled={busy} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="exp-pw2" className="text-xs">Repeat it</Label>
                <Input id="exp-pw2" type="password" autoComplete="new-password"
                       value={confirm} onChange={(e) => setConfirm(e.target.value)}
                       disabled={busy}
                       className={cn(confirm && confirm !== password && "border-destructive")} />
                {confirm && confirm !== password && (
                  <p className="text-xs text-destructive">These do not match.</p>
                )}
              </div>
              <p className="sm:col-span-2 text-xs text-muted-foreground">
                {/* Said out loud because there is no recovery path: the file is
                    encrypted in the browser and the password is never stored. */}
                Nothing here remembers it. Send it to the recipient separately
                from the file.
              </p>
            </div>
          )}
        </div>

        </div>

        <DialogFooter className="shrink-0 gap-2 border-t px-6 py-4">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {closeLabel}
          </Button>
          <Button type="button" variant="outline" onClick={() => doExport("csv")}
                  disabled={busy || blocked || protect}
                  title={protect ? "A CSV cannot be encrypted" : undefined}>
            {exporting === "csv"
              ? <><Loader2 className="h-4 w-4 animate-spin" /> Exporting…</>
              : <><FileText className="h-4 w-4" /> CSV</>}
          </Button>
          {/* Excel stays the primary action whether or not it is protected —
              it is the same file and the same button, and moving the main
              action elsewhere when the checkbox is ticked would be a second
              thing to learn. */}
          <Button type="button" onClick={() => doExport("xlsx")}
                  disabled={busy || blocked || (protect && !passwordReady)}>
            {exporting === "xlsx"
              ? <><Loader2 className="h-4 w-4 animate-spin" /> {protect ? "Encrypting…" : "Exporting…"}</>
              : protect
                ? <><Lock className="h-4 w-4" /> Protected Excel</>
                : <><FileSpreadsheet className="h-4 w-4" /> Excel</>}
          </Button>
          {protect && (
            <Button type="button" variant="outline" onClick={() => doExport("pdf")}
                    disabled={busy || blocked || !passwordReady}>
              {exporting === "pdf"
                ? <><Loader2 className="h-4 w-4 animate-spin" /> Encrypting…</>
                : <><FileText className="h-4 w-4" /> Protected PDF</>}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
