import { useRef, useState } from "react";
import { CheckCircle2, Download, FileSpreadsheet, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { machineApi } from "@/lib/api/mptv/machines";
import type { SerialSheetRow } from "@/lib/serialSheet";

const SERIAL_SHEET_ACCEPT = ".xlsx,.xls,.csv";

interface Problem {
  title: string;
  items: string[];
}

/**
 * Upload serial numbers from a spreadsheet instead of typing them.
 *
 * Everything that would be refused on save is caught here, at upload, and named
 * in full — repeats inside the file, serials already on another line of the
 * same form, serials already in stock, more serials than can be received. A
 * file that passes is handed to `onLoaded` and fills the form as if typed; the
 * save still runs its own checks.
 *
 * The spreadsheet library is loaded on first use, not with the page.
 */
export function SerialUploadButton({
  max, maxLabel, assetColumns = false, usedElsewhere = [], onLoaded, disabled = false,
}: {
  /** The most serials this line or form can take. */
  max: number;
  /** Completes "only {max} …", e.g. "are outstanding on this line". */
  maxLabel: string;
  /** Read Make / Expiry / Maintenance columns too (assets). */
  assetColumns?: boolean;
  /** Serials already entered elsewhere on the same form. */
  usedElsewhere?: string[];
  onLoaded: (rows: SerialSheetRow[], fileName: string) => void;
  disabled?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loaded, setLoaded] = useState<{ count: number; file: string } | null>(null);

  const downloadTemplate = async () => {
    try {
      const { downloadSerialTemplate } = await import("@/lib/serialSheet");
      downloadSerialTemplate();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create the template");
    }
  };

  const readFile = async (file: File) => {
    setBusy(true);
    setProblem(null);
    setLoaded(null);
    try {
      const { parseSerialSheet } = await import("@/lib/serialSheet");
      const { rows, duplicates, problems } = await parseSerialSheet(file, { assetColumns });
      const name = file.name;
      const n = rows.length;

      if (n === 0) {
        setProblem({ title: `No serial numbers found in ${name}. Put them in the Serial No column, one per row.`, items: [] });
        return;
      }
      if (duplicates.length) {
        setProblem({ title: `${duplicates.length} serial number${duplicates.length === 1 ? " appears" : "s appear"} more than once in ${name}`, items: duplicates });
        return;
      }
      if (problems.length) {
        setProblem({ title: `Fix ${problems.length === 1 ? "this row" : "these rows"} in ${name} and upload it again`, items: problems });
        return;
      }
      if (n > max) {
        setProblem({ title: `${name} has ${n} serial numbers, but only ${max} ${maxLabel}.`, items: [] });
        return;
      }

      const elsewhere = new Set(usedElsewhere.map((s) => s.trim().toLowerCase()).filter(Boolean));
      const clash = rows.filter((r) => elsewhere.has(r.serial_no.toLowerCase())).map((r) => r.serial_no);
      if (clash.length) {
        setProblem({ title: `${clash.length} of these ${clash.length === 1 ? "is" : "are"} already entered on another line`, items: clash });
        return;
      }

      // Named in full now rather than one at a time on save.
      try {
        const res = await machineApi.checkSerials(rows.map((r) => r.serial_no));
        const taken = res.data?.taken ?? [];
        if (taken.length) {
          setProblem({
            title: `${taken.length} of these serial numbers ${taken.length === 1 ? "is" : "are"} already in stock`,
            items: taken.map((t) => `${t.serial_no} — ${t.machine_id}`),
          });
          return;
        }
      } catch {
        // Not a reason to refuse the file: the save checks again.
        toast.warning("Could not check these against stock now — they will be checked when you save");
      }

      onLoaded(rows, name);
      setLoaded({ count: n, file: name });
    } catch (err) {
      setProblem({ title: err instanceof Error ? err.message : "Could not read that file", items: [] });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={inputRef}
          type="file"
          accept={SERIAL_SHEET_ACCEPT}
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            // Cleared so choosing the same file again (after fixing it) fires.
            e.target.value = "";
            if (file) void readFile(file);
          }}
        />
        <Button type="button" variant="outline" size="sm" className="h-9"
                disabled={disabled || busy} onClick={() => inputRef.current?.click()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSpreadsheet className="h-4 w-4" />}
          {busy ? "Reading…" : "Upload serials (Excel)"}
        </Button>
        <Button type="button" variant="ghost" size="sm" className="h-9 text-muted-foreground"
                onClick={downloadTemplate}>
          <Download className="h-4 w-4" /> Template
        </Button>
      </div>

      {loaded && !problem && (
        <p className="flex items-center gap-1.5 text-xs text-emerald-600">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          {loaded.count} serial number{loaded.count === 1 ? "" : "s"} loaded from {loaded.file}
        </p>
      )}

      {problem && (
        <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          <div className="flex items-start justify-between gap-2">
            <p className="font-medium">{problem.title}</p>
            <button type="button" aria-label="Dismiss" className="shrink-0 opacity-70 hover:opacity-100"
                    onClick={() => setProblem(null)}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {problem.items.length > 0 && (
            <ul className="mt-1.5 max-h-32 space-y-0.5 overflow-y-auto font-mono">
              {problem.items.map((item, i) => <li key={i}>{item}</li>)}
            </ul>
          )}
          <p className="mt-1.5 text-muted-foreground">Nothing was loaded. Fix the file and upload it again.</p>
        </div>
      )}
    </div>
  );
}
