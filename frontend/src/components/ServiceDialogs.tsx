import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, PackageOpen, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { RecordCombobox, type ComboOption } from "@/components/RecordCombobox";
import { TicketSubjectPicker, type TicketSubject } from "@/components/TicketSubjectPicker";
import { SerialCheckField } from "@/components/SerialCheckField";
import {
  EMPTY_SERIAL_CHECK, serialCheckError, serialCheckPayload, type SerialCheckValue,
} from "@/lib/serialCheck";
import { machineApi } from "@/lib/api/mptv/machines";
import { serviceCaseApi } from "@/lib/api/mptv/serviceCases";
import { vendorApi } from "@/lib/api/mptv/vendors";
import { publishDataChange } from "@/lib/dataRefresh";
import { todayIso } from "@/lib/mptv";
import { OUTCOME_LABEL, RESULT_LABEL } from "@/lib/serviceCase";
import type { Machine } from "@/types/mptv/machines";
import type {
  OldStockUnit,
  ReturnableUnit,
  ServiceCase,
  ServiceCaseOutcome,
  ServiceResult,
} from "@/types/mptv/serviceCases";
import type { Vendor } from "@/types/mptv/vendors";

const unitOption = (u: ReturnableUnit): ComboOption => ({
  value: String(u.id),
  label: `${u.machine_id} · ${u.item_name || "Unit"}`,
  hint: u.serial_no ? `SN ${u.serial_no}` : undefined,
  meta: [u.mac_address, u.holder?.party_name].filter(Boolean).join(" · ") || undefined,
});

const refresh = () => publishDataChange("machines", "inventory", "stock", "service");

/**
 * Take a sold unit back — the first turn of its Returns & Service case.
 *
 * Who is returning it, which of their units, and the serial check against the
 * one they were given. Pass `preset` to start from a known unit (the unit page,
 * a sale line); the holder then comes from the server and is not asked.
 */
export function RecordReturnDialog({ open, onOpenChange, onDone, preset = null }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: (created: ServiceCase) => void;
  preset?: ReturnableUnit | null;
}) {
  const [kind, setKind]         = useState<"customer" | "operator">("operator");
  const [subject, setSubject]   = useState<TicketSubject | null>(null);
  const [units, setUnits]       = useState<ReturnableUnit[]>([]);
  const [unitsLoading, setUnitsLoading] = useState(false);
  const [searchMode, setSearchMode] = useState(false);
  const [term, setTerm]         = useState("");
  const [found, setFound]       = useState<ReturnableUnit[]>([]);
  const [finding, setFinding]   = useState(false);
  const [unitId, setUnitId]     = useState("");
  const [serial, setSerial]     = useState<SerialCheckValue>(EMPTY_SERIAL_CHECK);
  const [receivedOn, setReceivedOn] = useState(todayIso());
  const [problem, setProblem]   = useState("");
  const [notes, setNotes]       = useState("");
  const [saving, setSaving]     = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    if (!open) return;
    setKind("operator"); setSubject(null); setUnits([]); setSearchMode(false); setTerm(""); setFound([]);
    setUnitId(preset ? String(preset.id) : ""); setSerial(EMPTY_SERIAL_CHECK);
    setReceivedOn(todayIso()); setProblem(""); setNotes("");
  }, [open, preset]);

  // What this party holds now — including a box they got as a replacement.
  // In search mode the unit is found first and the party only fills a gap, so
  // choosing the party must not clear the unit already picked.
  useEffect(() => {
    if (searchMode) return;
    if (!subject) { setUnits([]); return; }
    setUnitsLoading(true);
    serviceCaseApi.returnable({ party_type: subject.type, party_id: subject.id })
      .then((r) => setUnits(r.data ?? []))
      .catch((err) => { setUnits([]); toast.error(err instanceof Error ? err.message : "Could not load their units"); })
      .finally(() => setUnitsLoading(false));
    setUnitId("");
  }, [subject, searchMode]);

  // "Search any sold unit": by serial, MAC or code, across everybody.
  useEffect(() => {
    if (!searchMode) return;
    const mine = ++seq.current;
    const t = setTimeout(() => {
      if (!term.trim()) { setFound([]); return; }
      setFinding(true);
      serviceCaseApi.returnable({ search: term.trim() })
        .then((r) => { if (mine === seq.current) setFound(r.data ?? []); })
        .catch(() => { if (mine === seq.current) setFound([]); })
        .finally(() => { if (mine === seq.current) setFinding(false); });
    }, 250);
    return () => clearTimeout(t);
  }, [term, searchMode]);

  const selected: ReturnableUnit | null = preset
    ?? units.find((u) => String(u.id) === unitId)
    ?? found.find((u) => String(u.id) === unitId)
    ?? null;
  // A unit found by search whose holder the server cannot name still needs one.
  const needsParty = !preset && (!searchMode || (selected !== null && !selected.holder));

  useEffect(() => { setSerial(EMPTY_SERIAL_CHECK); }, [unitId]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) { toast.error("Pick the unit that came back"); return; }
    if (needsParty && !subject) { toast.error("Who is returning it?"); return; }
    if (!problem.trim()) { toast.error("Say what is wrong with it"); return; }
    const serialError = serialCheckError(serial, selected.serial_no);
    if (serialError) { toast.error(serialError); return; }

    setSaving(true);
    try {
      const res = await serviceCaseApi.create({
        unit_id: selected.id,
        received_on: receivedOn,
        problem: problem.trim(),
        notes: notes.trim(),
        ...serialCheckPayload(serial, selected.serial_no),
        ...(needsParty && subject
          ? { party_type: subject.type, ...(subject.type === "customer" ? { customer_id: subject.id } : { operator_id: subject.id }) }
          : {}),
      });
      toast.success(res.message ?? "Return recorded");
      refresh();
      onDone(res.data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not record the return");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!saving) onOpenChange(v); }}>
      <DialogContent onInteractOutside={(e) => e.preventDefault()} className="max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Record a return</DialogTitle>
          <p className="text-sm text-muted-foreground">
            A sold unit back with a problem. It comes into inventory now, and is sent to service from its case.
          </p>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-4">
          {preset ? (
            <div className="rounded-lg border bg-muted/30 p-3 text-sm">
              <p className="font-medium text-card-foreground">{preset.machine_id} · {preset.item_name || "Unit"}</p>
              <p className="text-xs text-muted-foreground">
                {preset.holder?.party_name ? `With ${preset.holder.party_name}` : "Holder not on record"}
                {preset.serial_no ? ` · SN ${preset.serial_no}` : ""}
              </p>
            </div>
          ) : (
            <>
              {needsParty && (
                <div className="grid grid-cols-1 sm:grid-cols-[10rem_1fr] gap-3">
                  <div className="space-y-1.5">
                    <Label>Returned by</Label>
                    <Select value={kind} onValueChange={(v) => { setKind(v as "customer" | "operator"); setSubject(null); }}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="operator">Operator</SelectItem>
                        <SelectItem value="customer">Customer</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label>{kind === "operator" ? "Operator" : "Customer"} <span className="text-destructive">*</span></Label>
                    <TicketSubjectPicker kind={kind} value={subject} onChange={(s) => setSubject(s)} />
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label>Unit that came back <span className="text-destructive">*</span></Label>
                  <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs"
                          onClick={() => { setSearchMode((m) => !m); setUnitId(""); }}>
                    <Search className="h-3.5 w-3.5" />
                    {searchMode ? "Pick from their units" : "Search any sold unit by serial"}
                  </Button>
                </div>
                {searchMode ? (
                  <RecordCombobox
                    options={found.map(unitOption)}
                    value={unitId}
                    onChange={setUnitId}
                    onSearch={setTerm}
                    loading={finding}
                    placeholder="Serial, MAC or unit code…"
                    searchPlaceholder="Serial, MAC or unit code…"
                    emptyText={term.trim() ? "No unit out with anybody matches that" : "Start typing a serial"}
                  />
                ) : (
                  <RecordCombobox
                    options={units.map(unitOption)}
                    value={unitId}
                    onChange={setUnitId}
                    disabled={!subject}
                    loading={unitsLoading}
                    placeholder={!subject ? "Pick who is returning it first"
                      : unitsLoading ? "Loading their units…"
                      : units.length ? "Which of their units? Serial, MAC or code…" : "Nothing of ours is on record with them"}
                  />
                )}
              </div>
            </>
          )}

          {selected && (
            <SerialCheckField
              id="ret"
              label="Serial on the returned box"
              expected={selected.serial_no}
              expectedLabel="the one given to them"
              value={serial}
              onChange={setSerial}
              disabled={saving}
            />
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="ret-date">Received on</Label>
              <Input id="ret-date" type="date" max={todayIso()} value={receivedOn}
                     onChange={(e) => setReceivedOn(e.target.value)} />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="ret-problem">What is wrong with it <span className="text-destructive">*</span></Label>
            <Textarea id="ret-problem" rows={2} value={problem} placeholder="No signal, dead, remote not pairing…"
                      onChange={(e) => setProblem(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ret-notes">Notes</Label>
            <Textarea id="ret-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>
              {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : <><PackageOpen className="h-4 w-4" /> Take it back</>}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export type ServiceStepKind = "send" | "back" | "replacement" | "close";

/**
 * One turn on an open case: out to a service centre, back in, a replacement
 * handed over, or where it ends up. Every physical turn carries its serial
 * check against the serial the last turn recorded.
 */
export function ServiceStepDialog({ open, onOpenChange, step, serviceCase, onDone, initialOutcome }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  step: ServiceStepKind;
  serviceCase: ServiceCase;
  onDone: (updated: ServiceCase) => void;
  initialOutcome?: ServiceCaseOutcome;
}) {
  const c = serviceCase;
  const canDeliver = c.source === "return" && !!c.party_type && !c.replacement_unit_id;

  const [date, setDate]         = useState(todayIso());
  const [notes, setNotes]       = useState("");
  const [serial, setSerial]     = useState<SerialCheckValue>(EMPTY_SERIAL_CHECK);
  const [vendors, setVendors]   = useState<Vendor[]>([]);
  const [vendorId, setVendorId] = useState("");
  const [centre, setCentre]     = useState("");
  const [result, setResult]     = useState<ServiceResult>("repaired");
  const [stock, setStock]       = useState<Machine[]>([]);
  const [replacementId, setReplacementId] = useState("");
  const [outcome, setOutcome]   = useState<ServiceCaseOutcome>("restocked");
  const [saving, setSaving]     = useState(false);

  useEffect(() => {
    if (!open) return;
    setDate(todayIso()); setNotes(""); setSerial(EMPTY_SERIAL_CHECK);
    setVendorId(""); setCentre(step === "send" ? c.service_centre : ""); setResult("repaired");
    setReplacementId("");
    setOutcome(initialOutcome ?? (canDeliver ? "delivered" : "restocked"));
    if (step === "send") {
      vendorApi.list({ per_page: "all" }).then((r) => setVendors(r.data ?? [])).catch(() => setVendors([]));
    }
    if (step === "replacement") {
      machineApi.list({ inventory_class: "stock", status: "in_stock", sellable: "1", per_page: "all" })
        .then((r) => setStock(r.data ?? [])).catch(() => setStock([]));
    }
  }, [open, step, c.service_centre, initialOutcome, canDeliver]);

  useEffect(() => { setSerial(EMPTY_SERIAL_CHECK); }, [replacementId, outcome]);

  // Same item first — a set-top box is replaced by a set-top box.
  const stockOptions = useMemo<ComboOption[]>(() => {
    const same = (m: Machine) => (m.name || m.item_type || "").trim().toLowerCase() === c.item_name.trim().toLowerCase();
    return [...stock].sort((a, b) => Number(same(b)) - Number(same(a))).map((m) => ({
      value: String(m.id),
      label: `${m.machine_id} · ${m.name || m.item_type || m.model}`,
      hint: m.serial_no ? `SN ${m.serial_no}` : undefined,
      meta: m.mac_address || undefined,
      group: same(m) ? "Same item" : "Other items",
    }));
  }, [stock, c.item_name]);
  const replacement = stock.find((m) => String(m.id) === replacementId) ?? null;

  const needsSerial = step !== "close" || outcome === "delivered";
  const expected = step === "replacement" ? replacement?.serial_no ?? null : c.current_serial;
  const expectedLabel = step === "send" ? "the one received"
    : step === "back" ? "the one sent"
    : step === "replacement" ? `the one on record for ${replacement?.machine_id ?? "this unit"}`
    : "the one back from service";

  const title = step === "send" ? "Send to service"
    : step === "back" ? "Back from service"
    : step === "replacement" ? "Give a replacement"
    : "Close the case";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (step === "send" && !vendorId && !centre.trim()) { toast.error("Which service centre is it going to?"); return; }
    if (step === "replacement" && !replacement) { toast.error("Pick the replacement unit"); return; }
    if (needsSerial) {
      const err = serialCheckError(serial, expected);
      if (err) { toast.error(err); return; }
    }
    const check = needsSerial ? serialCheckPayload(serial, expected) : {};
    setSaving(true);
    try {
      const res = step === "send"
        ? await serviceCaseApi.send(c.id, {
            ...serialCheckPayload(serial, expected), sent_on: date, notes: notes.trim(),
            vendor_id: vendorId ? Number(vendorId) : null, service_centre: centre.trim(),
          })
        : step === "back"
          ? await serviceCaseApi.back(c.id, { ...serialCheckPayload(serial, expected), back_on: date, result, notes: notes.trim() })
          : step === "replacement"
            ? await serviceCaseApi.replacement(c.id, {
                ...serialCheckPayload(serial, expected), replacement_unit_id: Number(replacementId),
                given_on: date, notes: notes.trim(),
              })
            : await serviceCaseApi.close(c.id, { ...check, outcome, closed_on: date, notes: notes.trim() });
      toast.success(res.message ?? "Saved");
      refresh();
      onDone(res.data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save");
    } finally {
      setSaving(false);
    }
  };

  const outcomes: ServiceCaseOutcome[] = canDeliver
    ? ["delivered", "restocked", "old_stock", "scrapped"]
    : ["restocked", "old_stock", "scrapped"];

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!saving) onOpenChange(v); }}>
      <DialogContent onInteractOutside={(e) => e.preventDefault()} className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title} — {c.unit_code}</DialogTitle>
          <p className="text-sm text-muted-foreground">{c.case_code} · {c.item_name}{c.party_name ? ` · ${c.party_name}` : ""}</p>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-4">
          {step === "send" && (
            <>
              <div className="space-y-1.5">
                <Label>Service centre <span className="text-destructive">*</span></Label>
                <RecordCombobox
                  options={vendors.map((v) => ({ value: String(v.id), label: v.name, hint: v.vendor_code || undefined }))}
                  value={vendorId}
                  onChange={(v) => { setVendorId(v); if (v) setCentre(""); }}
                  placeholder={vendors.length ? "Pick a supplier…" : "No suppliers on record — type the name below"}
                />
                <Input value={centre} disabled={!!vendorId} placeholder="…or type the service centre's name"
                       onChange={(e) => { setCentre(e.target.value); if (e.target.value) setVendorId(""); }} />
              </div>
            </>
          )}

          {step === "back" && (
            <div className="space-y-1.5">
              <Label>What the service centre did</Label>
              <Select value={result} onValueChange={(v) => setResult(v as ServiceResult)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(Object.keys(RESULT_LABEL) as ServiceResult[]).map((r) => (
                    <SelectItem key={r} value={r}>{RESULT_LABEL[r]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {step === "replacement" && (
            <div className="space-y-1.5">
              <Label>Replacement from stock <span className="text-destructive">*</span></Label>
              <RecordCombobox
                options={stockOptions}
                value={replacementId}
                onChange={setReplacementId}
                placeholder={stockOptions.length ? "Serial, MAC or unit code…" : "Nothing sellable in stock"}
              />
              <p className="text-xs text-muted-foreground">
                {c.party_name ?? "They"} keep the replacement. The returned unit stays on this case until it is
                put in stock, moved to Old stock or scrapped.
              </p>
            </div>
          )}

          {step === "close" && (
            <div className="space-y-1.5">
              <Label>Where it goes</Label>
              <Select value={outcome} onValueChange={(v) => setOutcome(v as ServiceCaseOutcome)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {outcomes.map((o) => (
                    <SelectItem key={o} value={o}>
                      {o === "delivered" ? `Hand back to ${c.party_name ?? "them"}` : OUTCOME_LABEL[o]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {outcome === "delivered" && "The unit goes back to its owner under the same sale."}
                {outcome === "restocked" && "Sellable again — it can go on a new order."}
                {outcome === "old_stock" && "Kept aside as used stock in the Old stock panel on the Stock page."}
                {outcome === "scrapped" && "Written off. The unit stays on record as inactive."}
              </p>
            </div>
          )}

          {needsSerial && (step !== "replacement" || replacement) && (
            <SerialCheckField
              id={`step-${step}`}
              label={step === "send" ? "Serial on the box going out"
                : step === "back" ? "Serial on the box that came back"
                : step === "replacement" ? "Serial on the replacement box"
                : "Serial on the box handed back"}
              expected={expected}
              expectedLabel={expectedLabel}
              value={serial}
              onChange={setSerial}
              disabled={saving}
            />
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor={`step-${step}-date`}>Date</Label>
              <Input id={`step-${step}-date`} type="date" max={todayIso()} value={date}
                     onChange={(e) => setDate(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`step-${step}-notes`}>Notes</Label>
            <Textarea id={`step-${step}-notes`} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)}
                      placeholder={step === "send" ? "Docket number, courier…" : undefined} />
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>
              {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : title}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Old stock → service in one press: opens the box's case (it is already in our
 * hands, so there is nothing to receive) and records it going out, with the
 * serial on the box checked against the serial on record.
 */
export function OldStockServiceDialog({ open, onOpenChange, unit, onDone }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  unit: OldStockUnit | null;
  onDone: (created: ServiceCase) => void;
}) {
  const [vendors, setVendors]   = useState<Vendor[]>([]);
  const [vendorId, setVendorId] = useState("");
  const [centre, setCentre]     = useState("");
  const [serial, setSerial]     = useState<SerialCheckValue>(EMPTY_SERIAL_CHECK);
  const [date, setDate]         = useState(todayIso());
  const [problem, setProblem]   = useState("");
  const [saving, setSaving]     = useState(false);

  useEffect(() => {
    if (!open) return;
    setVendorId(""); setCentre(""); setSerial(EMPTY_SERIAL_CHECK); setDate(todayIso()); setProblem("");
    vendorApi.list({ per_page: "all" }).then((r) => setVendors(r.data ?? [])).catch(() => setVendors([]));
  }, [open]);

  if (!unit) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vendorId && !centre.trim()) { toast.error("Which service centre is it going to?"); return; }
    const err = serialCheckError(serial, unit.serial_no);
    if (err) { toast.error(err); return; }
    setSaving(true);
    try {
      const res = await serviceCaseApi.create({
        unit_id: unit.id,
        source: "old_stock",
        received_on: date,
        problem: problem.trim(),
        serial_matches: false,
        send: {
          ...serialCheckPayload(serial, unit.serial_no),
          sent_on: date,
          vendor_id: vendorId ? Number(vendorId) : null,
          service_centre: centre.trim(),
        },
      });
      toast.success(res.message ?? "Sent to service");
      refresh();
      onDone(res.data);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not send it to service");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!saving) onOpenChange(v); }}>
      <DialogContent onInteractOutside={(e) => e.preventDefault()} className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Send to service — {unit.machine_id}</DialogTitle>
          <p className="text-sm text-muted-foreground">
            {unit.item_name}{unit.returned_by ? ` · returned by ${unit.returned_by}` : ""}. It leaves Old stock and
            gets a Returns &amp; Service case.
          </p>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <Label>Service centre <span className="text-destructive">*</span></Label>
            <RecordCombobox
              options={vendors.map((v) => ({ value: String(v.id), label: v.name, hint: v.vendor_code || undefined }))}
              value={vendorId}
              onChange={(v) => { setVendorId(v); if (v) setCentre(""); }}
              placeholder={vendors.length ? "Pick a supplier…" : "No suppliers on record — type the name below"}
            />
            <Input value={centre} disabled={!!vendorId} placeholder="…or type the service centre's name"
                   onChange={(e) => { setCentre(e.target.value); if (e.target.value) setVendorId(""); }} />
          </div>
          <SerialCheckField
            id="os-send"
            label="Serial on the box going out"
            expected={unit.serial_no}
            expectedLabel="the one on record"
            value={serial}
            onChange={setSerial}
            disabled={saving}
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="os-date">Sent on</Label>
              <Input id="os-date" type="date" max={todayIso()} value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="os-problem">What is wrong with it</Label>
            <Textarea id="os-problem" rows={2} value={problem} onChange={(e) => setProblem(e.target.value)} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>
              {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Sending…</> : "Send to service"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
