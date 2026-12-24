import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Loader2, PackageMinus, Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { RecordCombobox, type ComboOption } from "@/components/RecordCombobox";
import { FormDialogWrapper } from "@/components/FormDialogWrapper";
import { FormGrid, FormRow } from "@/components/FormGrid";
import { ticketMaterialApi } from "@/lib/api/mptv/ticketMaterials";
import { formatDateTime, statusClass } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { MaterialCatalogueItem, MaterialKind, TicketMaterial } from "@/types/mptv/ticketMaterials";

/**
 * What was used on this job, and the desk's ruling on it.
 *
 * Mounted twice, deliberately: on the office's ticket detail, where the help
 * desk approves, and on the technician's job screen, where the person who used
 * the material records it. `canApprove` is the only difference — the server
 * refuses a technician's approval regardless, so this prop decides what is
 * drawn, never what is allowed.
 *
 * Nothing here moves stock. Recording a line is a claim; approval is what
 * writes to the issue ledger, and reversing an approval puts it back. The whole
 * argument is in AdminTicketMaterialController.
 */
export function TicketMaterialsPanel({ ticketId, canApprove, canRecord, className }: {
  ticketId: number | string;
  /** Draw the approve / send-back controls. The server enforces it too. */
  canApprove: boolean;
  /** Draw the "record what was used" form. */
  canRecord: boolean;
  className?: string;
}) {
  const [rows, setRows]           = useState<TicketMaterial[]>([]);
  const [catalogue, setCatalogue] = useState<MaterialCatalogueItem[]>([]);
  const [loading, setLoading]     = useState(true);
  const [busy, setBusy]           = useState<number | null>(null);
  const [addOpen, setAddOpen]     = useState(false);
  const [rejectFor, setRejectFor] = useState<TicketMaterial | null>(null);
  const [reason, setReason]       = useState("");

  const load = useCallback(async () => {
    try {
      const res = await ticketMaterialApi.list(ticketId, { skipCache: true });
      setRows(res.data?.materials ?? []);
      setCatalogue(res.data?.catalogue ?? []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load what was used");
    } finally {
      setLoading(false);
    }
  }, [ticketId]);

  useEffect(() => { setLoading(true); void load(); }, [load]);

  const run = async (id: number, action: () => Promise<unknown>, done: string) => {
    setBusy(id);
    try {
      await action();
      toast.success(done);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That did not work");
    } finally {
      setBusy(null);
    }
  };

  const pending = rows.filter((r) => r.status === "pending").length;

  return (
    <div className={cn("bg-card rounded-xl border shadow-sm", className)}>
      <div className="p-4 border-b flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-card-foreground">Material used</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            {pending > 0
              ? `${pending} line${pending === 1 ? "" : "s"} waiting for the desk. Stock moves when they are approved.`
              : "Approved lines have already come out of stock."}
          </p>
        </div>
        {canRecord && (
          <Button size="sm" variant="outline" onClick={() => setAddOpen(true)}>
            <Plus className="h-4 w-4" /> Record material
          </Button>
        )}
      </div>

      <div className="divide-y">
        {loading && Array.from({ length: 2 }).map((_, i) => (
          <div key={i} className="p-4"><Skeleton className="h-5 w-64" /></div>
        ))}

        {!loading && rows.length === 0 && (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">
            Nothing has been recorded against this job.
          </p>
        )}

        {!loading && rows.map((r) => (
          <div key={r.id} className="flex flex-wrap items-start justify-between gap-3 p-4">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-card-foreground">
                {/* The measurement reads first — "200 m drop wire" is how the
                    technician says it, not "drop wire, quantity 200". */}
                {r.quantity} {r.uom} · {r.item_name ?? r.product_name}
                {r.item_kind === "asset" ? (
                  <span className="text-muted-foreground font-normal"> · asset</span>
                ) : r.item_kind === "serial" ? (
                  <span className="text-muted-foreground font-normal"> · {r.product_sku ? `${r.product_sku} · ` : ""}units</span>
                ) : r.product_sku ? (
                  <span className="text-muted-foreground font-normal"> · {r.product_sku}</span>
                ) : null}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">
                {r.recorded_by_name ? `${r.recorded_by_name}, ` : ""}{formatDateTime(r.recorded_at)}
                {r.approved_at && r.approved_by_name && (
                  <> · approved by {r.approved_by_name} {formatDateTime(r.approved_at)}</>
                )}
              </p>
              {r.notes && <p className="text-sm text-card-foreground mt-1">{r.notes}</p>}
              {r.status === "rejected" && r.reject_reason && (
                <p className="mt-1 text-xs text-destructive">Sent back: {r.reject_reason}</p>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <Badge className={cn("border capitalize", statusClass(r.status))}>{r.status}</Badge>

              {canApprove && r.status !== "approved" && !r.recorded_by_me && (
                <Button size="sm" disabled={busy !== null}
                        onClick={() => run(r.id, () => ticketMaterialApi.approve(r.id),
                          "Approved — the stock has moved")}>
                  {busy === r.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                  Approve
                </Button>
              )}
              {canApprove && (
                <Button size="sm" variant="outline" disabled={busy !== null}
                        onClick={() => { setReason(""); setRejectFor(r); }}>
                  <X className="h-4 w-4" />
                  {/* Taking back an approval puts the stock back, so it is not
                      the same word as refusing a fresh claim. */}
                  {r.status === "approved" ? "Reverse" : "Send back"}
                </Button>
              )}
              {canRecord && r.status !== "approved" && !canApprove && (
                <Button size="sm" variant="ghost" disabled={busy !== null}
                        aria-label="Remove this line"
                        onClick={() => run(r.id, () => ticketMaterialApi.remove(ticketId, r.id), "Line removed")}>
                  <Trash2 className="h-4 w-4 text-destructive" />
                </Button>
              )}
            </div>
          </div>
        ))}
      </div>

      <AddMaterialDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        catalogue={catalogue}
        onAdd={async (body) => {
          await ticketMaterialApi.add(ticketId, body);
          await load();
        }}
      />

      <FormDialogWrapper
        open={!!rejectFor}
        onOpenChange={(v) => { if (!v) setRejectFor(null); }}
        title={rejectFor?.status === "approved" ? "Reverse this approval?" : "Send this line back?"}
        saving={busy !== null}
        submitLabel={rejectFor?.status === "approved" ? "Reverse and restore stock" : "Send back"}
        onSubmit={(e) => {
          e.preventDefault();
          const row = rejectFor;
          if (!row) return;
          if (!reason.trim()) { toast.error("Say why"); return; }
          void run(row.id, () => ticketMaterialApi.reject(row.id, reason.trim()),
            row.status === "approved" ? "Approval reversed and the stock put back" : "Line sent back")
            .then(() => setRejectFor(null));
        }}
      >
        <p className="text-sm text-muted-foreground">
          {rejectFor?.status === "approved"
            ? "The stock this line took out will be put back exactly as it was."
            : "The technician sees the reason on their job screen."}
        </p>
        <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)}
                  placeholder="Wrong item, wrong quantity, already counted…" />
      </FormDialogWrapper>
    </div>
  );
}

/**
 * Choose the item and say how much.
 *
 * Assets AND stock (migration 207). Assets alone was migration 175's call, but
 * every unit the business actually carries is stock — ONTs, switches, cable — so the
 * picker offered nothing. Each option says which kind it is, because the kind
 * decides the quantity: a unit (an asset, a serialised ONT) is counted whole,
 * cable is measured.
 */
const KIND_GROUP: Record<MaterialKind, string> = {
  asset:  "Assets",
  serial: "Stock — counted in units",
  stock:  "Stock — by quantity",
};

const optionKey = (c: MaterialCatalogueItem) =>
  (c.kind ?? "asset") === "asset" ? `asset:${c.asset_type ?? ""}` : `product:${c.product_id ?? ""}`;

function AddMaterialDialog({ open, onOpenChange, catalogue, onAdd }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  catalogue: MaterialCatalogueItem[];
  onAdd: (body: { asset_type?: string; product_id?: number; quantity: number; notes?: string }) => Promise<void>;
}) {
  const [itemKey, setItemKey]   = useState("");
  const [quantity, setQuantity] = useState("");
  const [notes, setNotes]       = useState("");
  const [saving, setSaving]     = useState(false);

  useEffect(() => {
    if (!open) return;
    setItemKey(""); setQuantity(""); setNotes("");
  }, [open]);

  const options: ComboOption[] = useMemo(
    () => catalogue.map((c) => ({
      value: optionKey(c),
      label: c.name,
      hint: c.sku ?? null,
      meta: `${c.on_hand} ${c.unit || "nos"} in stock`,
      group: KIND_GROUP[c.kind ?? "asset"],
    })),
    [catalogue],
  );

  const chosen = catalogue.find((c) => optionKey(c) === itemKey) ?? null;
  const kind: MaterialKind = chosen?.kind ?? "asset";
  // A unit is a unit — half a switch is not a thing. Cable is measured.
  const wholeUnits = kind !== "stock";
  const unit = chosen?.unit || "nos";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chosen) { toast.error("Choose what was used"); return; }
    const qty = Number(quantity);
    if (!(qty > 0)) { toast.error("Quantity has to be more than zero"); return; }
    if (wholeUnits && !Number.isInteger(qty)) { toast.error(`${chosen.name} is counted in whole units`); return; }
    if (qty > chosen.on_hand) { toast.error(`Only ${chosen.on_hand} ${unit} in stock`); return; }

    setSaving(true);
    try {
      await onAdd({
        ...(kind === "asset"
          ? { asset_type: chosen.asset_type ?? "" }
          : { product_id: Number(chosen.product_id) }),
        quantity: qty,
        notes: notes.trim(),
      });
      toast.success("Recorded — it goes to the desk to approve");
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not record it");
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialogWrapper
      open={open}
      onOpenChange={onOpenChange}
      title="What was used?"
      saving={saving}
      onSubmit={submit}
      submitLabel="Record"
    >
      <FormGrid>
        <FormRow label="Item" required htmlFor="tm-item">
          <RecordCombobox
            id="tm-item"
            value={itemKey}
            onChange={setItemKey}
            options={options}
            placeholder="Search assets and stock…"
            searchPlaceholder="ONT, switch, cable, EDFA…"
            emptyText="Nothing like that is in stock"
          />
        </FormRow>

        <FormRow
          label="Quantity"
          required
          htmlFor="tm-qty"
          hint={chosen
            ? `${chosen.on_hand} ${unit} in stock right now.${wholeUnits ? " Counted in whole units." : ""}`
            : "Choose the item first."}
        >
          <div className="flex items-center gap-2">
            <Input id="tm-qty" type="number" min={wholeUnits ? "1" : "0.001"} step={wholeUnits ? "1" : "0.001"}
                   className="sm:w-40" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
            <span className="text-sm text-muted-foreground">{unit}</span>
          </div>
        </FormRow>

        <FormRow label="Notes" htmlFor="tm-notes">
          <Textarea id="tm-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)}
                    placeholder="Where it went, why this much…" />
        </FormRow>
      </FormGrid>

      <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
        <PackageMinus className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        Recording this does not take it out of stock. The help desk approves it,
        and the inventory moves then.
      </p>
    </FormDialogWrapper>
  );
}

export default TicketMaterialsPanel;
