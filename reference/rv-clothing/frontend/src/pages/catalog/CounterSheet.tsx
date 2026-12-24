import { useCallback, useEffect, useMemo, useState } from "react";
import { confirmAction } from "@/lib/confirm";
import { Barcode, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { api } from "@/lib/api/admin";
import { newIdempotencyKey } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { counterSheetDocument, type CounterGroup } from "@/lib/barcode/labels";
import { PrintFrame } from "./PrintFrame";
import { type BundleRow, type LabelRow } from "./LabelTabs";

const TIER_ORDER = ["basic", "standard", "premium"];
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * "We keep pre-printed barcodes at the billing counter": beds, buckets and plates cannot carry a label,
 * so one A4 sheet holds every essential tier and every package with its barcode and rate. The cashier
 * scans the sheet; the till finds the item and its rate.
 */
export function CounterSheet({ printAt }: { printAt?: number | null }) {
  const { business, stockLocations } = useReference();
  const { can } = useAuth();
  const [rows, setRows] = useState<LabelRow[] | null>(null);
  const [packages, setPackages] = useState<BundleRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.get<LabelRow[]>("/labels/variants", { item_type: "essential", per_page: "all" });
      setRows(r.data ?? []);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
      setRows([]);
    }
    // Packages come from the Sets & Packages module — a server without it simply has none to list.
    try {
      const b = await api.get<BundleRow[]>("/bundles", { active: 1, per_page: "all" });
      setPackages((b.data ?? []).filter((x) => x.kind === "package"));
    } catch {
      setPackages([]);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const groups = useMemo<CounterGroup[]>(() => {
    const byItem = new Map<number, { name: string; cells: LabelRow[] }>();
    for (const r of rows ?? []) {
      const displayName = r.print_name || r.item_name;
      const g = byItem.get(r.item_id) ?? { name: displayName, cells: [] };
      g.cells.push(r);
      byItem.set(r.item_id, g);
    }
    const out: CounterGroup[] = [...byItem.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((g) => ({
        name: g.name,
        cells: g.cells
          .sort((a, b) => TIER_ORDER.indexOf(a.tier ?? "") - TIER_ORDER.indexOf(b.tier ?? ""))
          .map((r) => ({ caption: r.tier ? cap(r.tier) : r.size ?? r.variant_sku, price: r.price, barcode: r.barcode })),
      }));
    // Packages: nine to a block so a long list breaks cleanly across pages.
    for (let i = 0; i < packages.length; i += 9) {
      out.push({
        name: i === 0 ? "Packages" : "Packages (continued)", note: "Hostel packages sold as one",
        cells: packages.slice(i, i + 9).map((p) => ({ caption: [p.name, p.tier ? cap(p.tier) : null].filter(Boolean).join(" · "), price: p.price, barcode: p.barcode })),
      });
    }
    return out;
  }, [rows, packages]);

  const missingVariants = (rows ?? []).filter((r) => !r.barcode).map((r) => r.variant_id);
  const missingPackages = packages.filter((p) => !p.barcode).map((p) => p.id);
  const missing = missingVariants.length + missingPackages.length;
  const html = useMemo(() => counterSheetDocument(groups, business?.name), [groups, business?.name]);
  const totalCells = useMemo(() => groups.reduce((s, g) => s + g.cells.length, 0), [groups]);

  const logCounterPrint = () => {
    const locId = printAt ?? stockLocations[0]?.id ?? null;
    if (!locId) return;
    void api.post(
      "/label-prints",
      {
        location_id: locId,
        lines: [{ source_kind: "counter_sheet", qty: Math.max(1, totalCells), note: `Counter sheet (${totalCells} code${totalCells === 1 ? "" : "s"})` }],
      },
      { idempotencyKey: newIdempotencyKey() },
    ).catch(() => {});
  };

  const assign = async () => {
    if (!(await confirmAction({ title: `Assign ${missing} barcode${missing === 1 ? "" : "s"}?`, body: "Permanent barcode identifiers will be assigned to the items and packages shown without one.", confirmLabel: "Assign barcodes" }))) return;
    setBusy(true);
    try {
      const r = await api.post<{ count: number }>("/labels/assign-barcodes", { variant_ids: missingVariants.length ? missingVariants : undefined, bundle_ids: missingPackages });
      toast.success(r.message ?? `${r.data.count} barcode${r.data.count === 1 ? "" : "s"} given`);
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (rows === null) return <div className="flex items-center justify-center gap-2 rounded-xl border bg-card py-16 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card px-4 py-3 text-sm shadow-sm">
        <p className="min-w-0 flex-1 text-muted-foreground">
          One A4 sheet with the barcode and rate of every hostel essential and package. Keep it at the counter and scan from it.
        </p>
        {missing > 0 && can("labels.print") && (
          <Button variant="outline" disabled={busy} onClick={assign}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Barcode className="h-4 w-4" />} Give {missing} missing barcode{missing === 1 ? "" : "s"}</Button>
        )}
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {groups.length === 0
        ? <p className="rounded-xl border bg-card py-16 text-center text-sm text-muted-foreground">No hostel essentials or packages yet — add them in Items & Variants.</p>
        : <PrintFrame html={html} title="Counter barcode sheet" className="h-[70vh]" onPrint={logCounterPrint} />}
    </div>
  );
}
