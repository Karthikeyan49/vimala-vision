import { useCallback, useEffect, useRef, useState } from "react";
import { useDiscardConfirm, useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { confirmAction } from "@/lib/confirm";
import { Barcode, Camera, CheckCircle, Loader2, PackageCheck, Truck } from "lucide-react";
import { toast } from "sonner";
import { Empty, Loading, Pill, SearchBox, shortDate, TopBar } from "@/components/mobile/Mobile";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { CameraScanButton } from "@/components/scan/CameraScanner";
import { api } from "@/lib/api/admin";
import { apiUpload, newIdempotencyKey } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { qty } from "@/lib/units";
import { useStallHome } from "./StallHome";
import { NumberStepper } from "@/components/forms";

interface TransferSummary {
  id: number;
  transfer_no: string;
  status: string;
  priority: string;
  created_at: string;
  dispatched_at: string | null;
  received_at: string | null;
  from_location_id: number;
  to_location_id: number;
  from_name: string;
  to_name: string;
  items: string | null;
  line_count: number;
  dispatched: number;
  received: number;
}

interface TransferLine {
  id: number;
  variant_id: number;
  variant_sku: string;
  size: string | null;
  item_name: string;
  uom: string;
  lot_no: string;
  requested_qty: number;
  dispatched_qty: number;
  received_qty: number;
  damaged_qty: number;
  in_transit_qty: number;
  pieces?: { code: string; status: string }[];
}

interface TransferDetail extends TransferSummary {
  lines: TransferLine[];
}

interface TickRow {
  on: boolean;
  received_qty: string;
  damaged_qty: string;
  piece_codes?: string[];
  damaged_piece_codes?: string[];
}

/**
 * Stall phone app — Receive: stock transfers sent to this stall from the warehouse.
 * Server-paginated status=in_transit + to_location_id, scan-to-count, received+damaged <= open cap, damage photo upload & discrepancy summary.
 */
export default function StallReceive() {
  const { stall, loading: stallLoading, reload: reloadHome } = useStallHome();
  const [rows, setRows] = useState<TransferSummary[]>([]);
  const [receivedRows, setReceivedRows] = useState<TransferSummary[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [page, setPage] = useState(1);
  const [details, setDetails] = useState<Record<number, TransferDetail>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<number | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const [form, setForm] = useState<Record<number, TickRow>>({});
  const [proofNote, setProofNote] = useState("");
  const [scanCode, setScanCode] = useState("");
  const [scanDamaged, setScanDamaged] = useState(false);
  const scanPending = useRef(false);
  const countStarted = useRef(false);
  const loadVersion = useRef(0);
  const receiptAttempt = useRef<{ signature: string; file: File | null; key: string; uploaded: boolean } | null>(null);
  const [damageFile, setDamageFile] = useState<File | null>(null);
  const [receiptTouched, setReceiptTouched] = useState(false);
  const { markClean } = useUnsavedChanges(openId !== null && receiptTouched, "stall-receipt");
  const confirmDiscard = useDiscardConfirm();
  const [search, setSearch] = useState("");

  const locId = stall?.location_id ?? null;

  const load = useCallback(async (targetPage = 1, append = false) => {
    const version = ++loadVersion.current;
    if (!locId) {
      setRows([]);
      setReceivedRows([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [inTransitRes, recRes] = await Promise.all([
        api.get<TransferSummary[]>("/transfers", { to_location_id: locId, status: "in_transit", search: search.trim() || undefined, page: targetPage, per_page: 20 }),
        targetPage === 1
          ? api.get<TransferSummary[]>("/transfers", { to_location_id: locId, status: "received", search: search.trim() || undefined, page: 1, per_page: 10 })
          : Promise.resolve(null),
      ]);
      if (version !== loadVersion.current) return;
      const pending = inTransitRes.data ?? [];
      const totalPages = (inTransitRes as { pagination?: { total_pages?: number } }).pagination?.total_pages ?? 1;
      setHasMore(targetPage < totalPages);
      setPage(targetPage);
      setRows((prev) => (append ? [...prev, ...pending] : pending));
      if (recRes) setReceivedRows(recRes.data ?? []);

      const loaded = await Promise.all(
        pending.map((t) =>
          api
            .get<TransferDetail>(`/transfers/${t.id}`)
            .then((r) => [t.id, r.data] as const)
            .catch(() => null),
        ),
      );
      const map: Record<number, TransferDetail> = {};
      if (version !== loadVersion.current) return;
      for (const entry of loaded) {
        if (entry) map[entry[0]] = entry[1];
      }
      setDetails((prev) => (append ? { ...prev, ...map } : map));
    } catch (e) {
      if (version === loadVersion.current) toast.error(errorMessage(e));
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  }, [locId, search]);

  useEffect(() => {
    void load(1, false);
  }, [load]);

  const ensureDetail = async (id: number): Promise<TransferDetail | null> => {
    if (details[id]) return details[id];
    try {
      const r = await api.get<TransferDetail>(`/transfers/${id}`);
      setDetails((prev) => ({ ...prev, [id]: r.data }));
      return r.data;
    } catch (e) {
      toast.error(errorMessage(e));
      return null;
    }
  };

  const startTicking = (t: TransferSummary) => confirmDiscard(() => { void prepareTicking(t); });
  const prepareTicking = async (t: TransferSummary) => {
    const d = await ensureDetail(t.id);
    if (!d) return;
    setOpenId(t.id);
    setReceiptTouched(false);
    countStarted.current = false;
    setProofNote("");
    setScanCode("");
    setScanDamaged(false);
    setDamageFile(null);
    setForm(
      Object.fromEntries(
        d.lines
          .filter((l) => l.in_transit_qty > 0)
          .map((l) => [l.id, { on: true, received_qty: l.pieces?.some((p) => p.status === "in_transit") ? "0" : String(l.in_transit_qty), damaged_qty: "0" }]),
      ),
    );
  };

  const setRow = (lineId: number, patch: Partial<TickRow>) => {
    setReceiptTouched(true);
    countStarted.current = true;
    setForm((prev) => ({ ...prev, [lineId]: { ...prev[lineId], ...patch } }));
  };

  const handleScan = async (t: TransferSummary, raw = scanCode) => {
    const code = raw.trim();
    if (!code || scanPending.current) return;
    scanPending.current = true;
    setScanCode("");
    try {
      const d = await ensureDetail(t.id);
      if (!d) return;
      const hit = (await api.get<{ type: string; code: string; variant_id: number | null; qty: number; label: string | null; lot_no?: string }>("/barcodes/lookup", { code, transfer_id: t.id })).data;
      const candidates = d.lines.filter((l) => l.variant_id === hit.variant_id && l.in_transit_qty > 0);
      const matches = candidates.filter((l) => hit.type === "piece"
        ? l.pieces?.some((p) => p.code === hit.code && p.status === "in_transit")
        : hit.type === "roll" ? l.lot_no === hit.lot_no : true);
      const line = matches.length === 1 ? matches[0] : undefined;
      if (!line) {
        if (matches.length > 1) {
          toast.error("More than one transfer line matches. Scan the exact piece or roll barcode, or enter the count on its line.");
          return;
        }
        toast.error(`${hit.label ?? code} is not awaiting receipt on ${t.transfer_no}`);
        return;
      }
      if (hit.type !== "piece" && line.pieces?.some((p) => p.status === "in_transit")) {
        toast.error("Scan the individual piece barcodes for this item.");
        return;
      }
      const cur = form[line.id];
      if (hit.type === "piece" && [...(cur?.piece_codes ?? []), ...(cur?.damaged_piece_codes ?? [])].includes(hit.code)) {
        toast.info(`Piece ${hit.code} was already scanned`);
        return;
      }
      const add = hit.type === "roll" ? line.in_transit_qty : hit.qty;
      const alreadyCounting = countStarted.current;
      const received = alreadyCounting ? Number(cur?.received_qty || 0) : 0;
      const damaged = Number(cur?.damaged_qty || 0);
      if (received + damaged + add > line.in_transit_qty + 0.0005) {
        toast.error(`${line.item_name}: cannot exceed ${qty(line.in_transit_qty, line.uom)} in transit`);
        return;
      }
      setReceiptTouched(true);
      countStarted.current = true;
      setForm((prev) => {
        const next: Record<number, TickRow> = {};
        for (const l of d.lines) {
          if (l.in_transit_qty <= 0) continue;
          const old = prev[l.id] ?? { on: true, received_qty: "0", damaged_qty: "0", piece_codes: [] };
          if (l.id === line.id) {
            next[l.id] = {
              on: true,
              received_qty: String(+(received + (scanDamaged ? 0 : add)).toFixed(3)),
              damaged_qty: String(+(damaged + (scanDamaged ? add : 0)).toFixed(3)),
              piece_codes: hit.type === "piece" && !scanDamaged ? [...(old.piece_codes ?? []), hit.code] : old.piece_codes,
              damaged_piece_codes: hit.type === "piece" && scanDamaged ? [...(old.damaged_piece_codes ?? []), hit.code] : old.damaged_piece_codes,
            };
          } else {
            next[l.id] = alreadyCounting ? old : { ...old, received_qty: "0" };
          }
        }
        return next;
      });
      toast.success(`${hit.label ?? code}: +${qty(add, line.uom)}`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      scanPending.current = false;
    }
  };

  const receive = async (t: TransferSummary, everything: boolean) => {
    const d = await ensureDetail(t.id);
    if (!d) return;
    const lines = everything
      ? d.lines
          .filter((l) => l.in_transit_qty > 0)
          .map((l) => ({ line_id: l.id, received_qty: l.in_transit_qty, damaged_qty: 0 }))
      : d.lines
          .filter((l) => l.in_transit_qty > 0 && form[l.id]?.on && (Number(form[l.id].received_qty) > 0 || Number(form[l.id].damaged_qty) > 0))
          .map((l) => ({
            line_id: l.id,
            received_qty: Number(form[l.id]?.received_qty || 0),
            damaged_qty: Number(form[l.id]?.damaged_qty || 0),
            piece_codes: form[l.id]?.piece_codes?.length ? form[l.id].piece_codes : undefined,
            damaged_piece_codes: form[l.id]?.damaged_piece_codes?.length ? form[l.id].damaged_piece_codes : undefined,
          }));

    if (!lines.length) {
      toast.error("Tick at least one item that arrived");
      return;
    }

    if (!(await confirmAction({ title: `Receive ${t.transfer_no}?`, body: "The entered arrived and damaged quantities will be recorded at this stall.", confirmLabel: "Receive stock" }))) return;
    const note = everything ? null : proofNote.trim() || null;
    const file = !everything && lines.some((line) => line.damaged_qty > 0) ? damageFile : null;
    const signature = JSON.stringify([t.id, lines, note]);
    if (receiptAttempt.current?.signature !== signature || receiptAttempt.current?.file !== file) {
      receiptAttempt.current = { signature, file, key: newIdempotencyKey(), uploaded: false };
    }
    const attempt = receiptAttempt.current;
    setBusy(t.id);
    try {
      if (attempt.file && !attempt.uploaded) {
        const fd = new FormData();
        fd.append("file", attempt.file);
        fd.append("caption", note || "Damaged in transit at stall");
        await apiUpload(`/transfers/${t.id}/damage-photo`, fd);
        attempt.uploaded = true;
      }
      const res = await api.post(
        `/transfers/${t.id}/receive`,
        { lines, proof_note: note },
        { idempotencyKey: attempt.key },
      );
      toast.success(res.message ?? `${t.transfer_no} received into stall stock`);
      markClean(); setReceiptTouched(false);
      setOpenId(null);
      setDamageFile(null);
      receiptAttempt.current = null;
      await load(1, false);
      reloadHome();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const renderCard = (t: TransferSummary, pending: boolean) => {
    const d = details[t.id];
    const ticking = openId === t.id;
    const partly = t.status === "part_received";
    const anyDamaged = ticking && d ? d.lines.some((l) => Number(form[l.id]?.damaged_qty || 0) > 0) : false;
    const missingSummary = ticking && d
      ? d.lines
          .filter((l) => l.in_transit_qty > 0)
          .map((l) => {
            const row = form[l.id];
            const accounted = row?.on ? Number(row.received_qty || 0) + Number(row.damaged_qty || 0) : 0;
            const miss = Math.max(0, +(l.in_transit_qty - accounted).toFixed(3));
            return miss > 0 ? `${l.item_name}: ${qty(miss, l.uom)} missing/remaining` : null;
          })
          .filter(Boolean)
      : [];

    return (
      <div key={t.id} className="rounded-2xl border bg-card p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-semibold text-card-foreground">{t.transfer_no}</p>
            <p className="text-xs text-muted-foreground">
              From {t.from_name} · {shortDate(t.dispatched_at ?? t.created_at)}
            </p>
            {t.items && <p className="mt-0.5 text-xs text-muted-foreground">{t.items}</p>}
          </div>
          <Pill tone={pending ? "warning" : "success"} icon={pending ? Truck : CheckCircle}>
            {pending ? (partly ? "Part received" : "On the way") : "Received"}
          </Pill>
        </div>

        {ticking && (
          <div className="mt-3 space-y-2">
            <div className="flex min-w-0 items-center gap-2">
              <Input
                value={scanCode}
                onChange={(e) => setScanCode(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void handleScan(t); } }}
                placeholder="Scan piece, item or bundle tag — Enter"
                aria-label="Scan barcode to count"
                className="h-10 min-w-0 flex-1 font-mono text-xs"
              />
              <CameraScanButton onScan={(code) => handleScan(t, code)} continuous />
              <Button type="button" size="icon" variant="outline" aria-label="Count barcode" title="Count barcode" onClick={() => void handleScan(t)}>
                <Barcode className="h-4 w-4" />
              </Button>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={scanDamaged} onCheckedChange={(checked) => setScanDamaged(checked === true)} />
              Scan as damaged
            </label>
          </div>
        )}

        {d && (
          <ul className="mt-3 divide-y rounded-xl border text-sm">
            {d.lines.map((l) => {
              const row = form[l.id];
              const left = l.in_transit_qty;
              const recNum = Number(row?.received_qty || 0);
              const dmgNum = Number(row?.damaged_qty || 0);
              return (
                <li key={l.id} className="space-y-2 px-3 py-2.5">
                  <div className="flex items-start gap-3">
                    {ticking && left > 0 && (
                      <Checkbox
                        className="mt-0.5"
                        checked={!!row?.on}
                        onCheckedChange={(v) => setRow(l.id, { on: v === true })}
                        aria-label={`Arrived: ${l.item_name}`}
                      />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium" title={l.size ? `${l.item_name} · ${l.size}` : l.item_name}>
                        {l.item_name}
                        {l.size ? <span className="text-muted-foreground"> · {l.size}</span> : null}
                      </span>
                      <span className="block font-mono text-xs text-muted-foreground">
                        {l.variant_sku}
                        {l.lot_no ? ` · Roll ${l.lot_no}` : ""}
                      </span>
                      {l.received_qty > 0 && left > 0 && (
                        <span className="block text-xs text-success">
                          {qty(l.received_qty, l.uom)} received · {qty(left, l.uom)} in transit
                        </span>
                      )}
                      {row?.piece_codes && row.piece_codes.length > 0 && (
                        <span className="block font-mono text-xs text-primary">Scanned: {row.piece_codes.join(", ")}</span>
                      )}
                      {!!row?.damaged_piece_codes?.length && (
                        <span className="block break-words font-mono text-xs">Damaged: {row.damaged_piece_codes.join(", ")}</span>
                      )}
                    </span>
                    <span className="shrink-0 text-right font-semibold tabular-nums">
                      {qty(pending ? left : l.received_qty, l.uom)}
                    </span>
                  </div>

                  {ticking && left > 0 && row?.on && (
                    <div className="grid grid-cols-2 gap-2 sm:pl-7">
                      <div className="text-xs text-muted-foreground">
                        Received ({l.uom})
                        <NumberStepper className="mt-1" aria-label={`Received (${l.uom}) — ${l.item_name}${l.size ? ` ${l.size}` : ""}`} uom={l.uom} min={0} max={Math.max(0, +(left - dmgNum).toFixed(3))}
                          disabled={l.pieces?.some((p) => p.status === "in_transit")} value={row.received_qty} onChange={(v) => setRow(l.id, { received_qty: v })} />
                      </div>
                      <div className="text-xs text-muted-foreground">
                        Damaged ({l.uom})
                        <NumberStepper className="mt-1" aria-label={`Damaged (${l.uom}) — ${l.item_name}${l.size ? ` ${l.size}` : ""}`} uom={l.uom} min={0} max={Math.max(0, +(left - recNum).toFixed(3))}
                          disabled={l.pieces?.some((p) => p.status === "in_transit")} value={row.damaged_qty} onChange={(v) => setRow(l.id, { damaged_qty: v })} />
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {ticking && missingSummary.length > 0 && (
          <div className="mt-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
            <strong>Discrepancy report:</strong> {missingSummary.join(" · ")}. Unreceived quantities stay in transit until resolved.
          </div>
        )}

        {ticking && anyDamaged && (
          <div className="mt-2">
            <label className={`${buttonVariants({ variant: "outline", size: "sm" })} cursor-pointer`}>
              <Camera className="h-4 w-4" /> {damageFile ? `Photo: ${damageFile.name}` : "Attach damage photo (optional)"}
              <input type="file" accept="image/*" className="hidden" onChange={(e) => setDamageFile(e.target.files?.[0] ?? null)} />
            </label>
          </div>
        )}

        {ticking && (
          <div className="mt-3">
            <Input
              placeholder="Note / lorry / bundle / discrepancy detail (optional)"
              value={proofNote}
              onChange={(e) => { setReceiptTouched(true); setProofNote(e.target.value); }}
              className="h-10"
            />
          </div>
        )}

        {pending ? (
          ticking ? (
            <div className="mt-3 grid grid-cols-2 gap-2">
              <Button className="min-h-12 h-auto whitespace-normal py-2 leading-tight" disabled={busy === t.id} onClick={() => void receive(t, false)}>
                {busy === t.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <PackageCheck className="h-4 w-4" />} Receive ticked
              </Button>
              <Button variant="outline" className="min-h-12 h-auto whitespace-normal py-2 leading-tight" disabled={busy === t.id} onClick={() => confirmDiscard(() => { setReceiptTouched(false); setOpenId(null); })}>
                Cancel
              </Button>
            </div>
          ) : (
            <div className="mt-3 grid grid-cols-2 gap-2">
              <Button className="min-h-12 h-auto whitespace-normal py-2 leading-tight" variant="outline" onClick={() => void startTicking(t)}>
                <PackageCheck className="h-4 w-4" /> Tick what arrived
              </Button>
              {!d?.lines.some((l) => l.pieces?.some((p) => p.status === "in_transit")) && <Button className="min-h-12 h-auto whitespace-normal py-2 leading-tight" disabled={!d || busy === t.id} onClick={() => void receive(t, true)}>
                {busy === t.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle className="h-4 w-4" />}{" "}
                {partly ? "The rest arrived" : "Everything arrived"}
              </Button>}
            </div>
          )
        ) : (
          t.received_at && <p className="mt-2 text-xs text-muted-foreground">Received {shortDate(t.received_at)}</p>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <TopBar
        back="/stall-app"
        title="Receive stock"
        sub={stall ? `${stall.location_name} · tick rolls and uniforms received` : "Stall stock receipt"}
      />
      {stall && <SearchBox value={search} onChange={setSearch} placeholder="Search transfer no or item…" />}

      {stallLoading || loading ? (
        <Loading />
      ) : !stall ? (
        <Empty icon={Truck} text="No live stall selected" />
      ) : rows.length === 0 && receivedRows.length === 0 ? (
        <Empty icon={Truck} text={search.trim() ? "No transfers match your search" : "No stock transfers have been dispatched to this stall yet"} />
      ) : (
        <>
          <section className="space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              On the way ({rows.length})
            </h2>
            {rows.length === 0 ? (
              <p className="rounded-2xl border bg-card px-4 py-3 text-sm text-muted-foreground">
                Nothing waiting in transit — everything sent has been received.
              </p>
            ) : (
              rows.map((t) => renderCard(t, true))
            )}
            {hasMore && (
              <Button variant="outline" className="w-full" onClick={() => void load(page + 1, true)}>
                Load more in-transit transfers
              </Button>
            )}
          </section>

          {receivedRows.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Received ({receivedRows.length})
              </h2>
              {receivedRows.map((t) => renderCard(t, false))}
            </section>
          )}
        </>
      )}
    </div>
  );
}
