import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  AlertTriangle, Barcode, CalendarDays, ChevronDown, PackageCheck, PackageX, Repeat, Send, Trash2, Undo2, Wrench,
} from "lucide-react";
import { toast } from "sonner";
import { DetailFieldGrid } from "@/components/DetailFieldGrid";
import { DetailTimeline, type TimelineItem } from "@/components/DetailTimeline";
import { InlineField } from "@/components/InlineField";
import { PageLoadingSkeleton } from "@/components/PageLoadingSkeleton";
import { RecordDetailPage } from "@/components/RecordDetailPage";
import { RecordProfileHeader } from "@/components/RecordProfileHeader";
import { SectionCard } from "@/components/SectionCard";
import { ServiceStepDialog, type ServiceStepKind } from "@/components/ServiceDialogs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { serviceCaseApi } from "@/lib/api/mptv/serviceCases";
import { useDataRefresh } from "@/lib/dataRefresh";
import { dash, formatDate } from "@/lib/mptv";
import { OUTCOME_LABEL, RESULT_LABEL, STAGE_CLASS, STAGE_LABEL, STEP_LABEL } from "@/lib/serviceCase";
import { inventoryStatusLabel } from "@/pages/Machines";
import { cn } from "@/lib/utils";
import type { Machine } from "@/types/mptv/machines";
import type { ServiceCaseDetail as CaseDetail, ServiceCaseOutcome } from "@/types/mptv/serviceCases";

/**
 * One returned unit's case: every turn it has taken, each with its serial
 * check, and the next step as the header's button.
 */
export default function ServiceCaseDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [row, setRow] = useState<CaseDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [step, setStep] = useState<ServiceStepKind | null>(null);
  const [outcome, setOutcome] = useState<ServiceCaseOutcome | undefined>(undefined);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const res = await serviceCaseApi.get(id);
      setRow(res.data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Case not found");
      navigate("/inventory/service");
    } finally {
      setLoading(false);
    }
  }, [id, navigate]);

  useEffect(() => { setLoading(true); void load(); }, [load]);
  useDataRefresh(["service"], () => { void load(); });

  const timeline: TimelineItem[] = useMemo(() => (row?.events ?? []).map((e) => ({
    label: e.step === "back" && e.result ? `${STEP_LABEL.back} — ${RESULT_LABEL[e.result]}` : STEP_LABEL[e.step],
    at: e.event_date,
    sortAt: e.created_at,
    by: e.recorded_by,
    tone: e.serial_matched === false ? "warn" : "done",
    description: (
      <>
        {e.serial_matched === true && (
          <span className="block text-xs text-emerald-600">Serial checked — same: {e.serial_no}</span>
        )}
        {e.serial_matched === false && (
          <span className="block text-xs text-amber-700 dark:text-amber-400">
            Serial differed — expected {dash(e.expected_serial)}, noted {e.serial_no}
          </span>
        )}
        {e.serial_matched === null && e.serial_no && e.step !== "received" && (
          <span className="block text-xs text-muted-foreground">Serial noted: {e.serial_no}</span>
        )}
        {e.step === "replacement" && e.unit_code && (
          <span className="block text-xs text-muted-foreground">Unit handed over: {e.unit_code}</span>
        )}
        {e.service_centre && <span className="block text-xs text-muted-foreground">Service centre: {e.service_centre}</span>}
        {e.notes && <span className="block text-xs text-muted-foreground">{e.notes}</span>}
      </>
    ),
  })), [row]);

  if (loading) return <PageLoadingSkeleton />;
  if (!row) return null;

  const openStep = (s: ServiceStepKind, o?: ServiceCaseOutcome) => { setOutcome(o); setStep(s); };
  const hasParty = !!row.party_type;
  const canDeliver = row.source === "return" && hasParty && !row.replacement_unit_id;
  const canReplace = hasParty && row.source === "return" && !row.replacement_unit_id && row.status !== "closed";
  const canClose = row.status === "received" || row.status === "serviced";
  const partyLink = row.party_type === "customer" && row.customer_id ? `/customers/${row.customer_id}`
    : row.party_type === "operator" && row.operator_id ? `/operators/${row.operator_id}` : null;

  const closeMenu = canClose && (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline">Close as <ChevronDown className="h-4 w-4" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {canDeliver && (
          <DropdownMenuItem onClick={() => openStep("close", "delivered")}>
            <Undo2 className="h-4 w-4" /> Hand back to {row.party_name ?? "them"}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => openStep("close", "restocked")}>
          <PackageCheck className="h-4 w-4" /> Put back in sellable stock
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => openStep("close", "old_stock")}>
          <PackageX className="h-4 w-4" /> Move to Old stock
        </DropdownMenuItem>
        <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => openStep("close", "scrapped")}>
          <Trash2 className="h-4 w-4" /> Scrap
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <RecordDetailPage>
      <RecordProfileHeader
        backTo="/inventory/service"
        backLabel="Returns & Service"
        crumb={row.case_code}
        icon={Wrench}
        eyebrow={row.case_code}
        status={
          <Badge className={cn("border", STAGE_CLASS[row.status])}>
            {row.status === "closed" && row.outcome ? OUTCOME_LABEL[row.outcome] : STAGE_LABEL[row.status]}
          </Badge>
        }
        title={`${row.unit_code ?? "Unit"} · ${row.item_name}`}
        subtitle={row.party_name
          ? <span>Returned by {row.party_name}{row.party_code ? ` (${row.party_code})` : ""}</span>
          : <span>From Old stock</span>}
        facts={[
          { icon: Barcode, label: "Serial given", value: row.issued_serial ?? "" },
          { icon: Barcode, label: "Serial now", value: row.current_serial ?? "" },
          { icon: CalendarDays, label: "Received", value: formatDate(row.received_on) },
          { icon: Wrench, label: "Service centre", value: row.service_centre },
        ]}
        actions={
          <>
            {row.status === "received" && (
              <Button size="sm" onClick={() => openStep("send")}><Send className="h-4 w-4" /> Send to service</Button>
            )}
            {row.status === "at_service" && (
              <Button size="sm" onClick={() => openStep("back")}><Undo2 className="h-4 w-4" /> Back from service</Button>
            )}
            {row.status === "serviced" && canDeliver && (
              <Button size="sm" onClick={() => openStep("close", "delivered")}>
                <Undo2 className="h-4 w-4" /> Hand back
              </Button>
            )}
            {row.status === "serviced" && (
              <Button size="sm" variant="outline" onClick={() => openStep("send")}><Send className="h-4 w-4" /> Send again</Button>
            )}
            {canReplace && (
              <Button size="sm" variant="outline" onClick={() => openStep("replacement")}>
                <Repeat className="h-4 w-4" /> Give replacement
              </Button>
            )}
            {closeMenu}
          </>
        }
      />

      {row.serial_mismatch && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            <span className="font-medium">Serial mismatch.</span> At least one turn noted a different serial from the
            one expected — see the journey below. The unit's record now carries {dash(row.current_serial)}
            {row.issued_serial && row.issued_serial !== row.current_serial ? `; they were given ${row.issued_serial}` : ""}.
          </p>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <SectionCard title="Journey" subtitle="Every turn, with its serial check">
            <DetailTimeline items={timeline} empty="Nothing recorded yet" />
          </SectionCard>
        </div>

        <div className="space-y-6">
          <SectionCard title="The unit">
            <DetailFieldGrid cols={2}>
              <InlineField label="Unit" display={
                <Link className="text-primary hover:underline" to={`/machines/${row.unit_id}`}>{row.unit_code}</Link>
              } />
              <InlineField label="Item" value={row.item_name} />
              <InlineField label="Status now" display={row.unit_status
                ? inventoryStatusLabel(row.unit_status, (row.unit_class ?? "stock") as Machine["inventory_class"])
                : "—"} />
              <InlineField label="Sale" display={row.sale_id
                ? <Link className="text-primary hover:underline" to={`/sales/${row.sale_id}`}>{row.sale_code}</Link>
                : "—"} />
            </DetailFieldGrid>
          </SectionCard>

          <SectionCard title={row.party_type === "customer" ? "Customer" : row.party_type === "operator" ? "Operator" : "Returned by"}>
            <DetailFieldGrid cols={2}>
              <InlineField label="Name" display={partyLink && row.party_name
                ? <Link className="text-primary hover:underline" to={partyLink}>{row.party_name}</Link>
                : dash(row.party_name ?? (row.source === "old_stock" ? "Old stock" : null))} />
              {row.party_code && <InlineField label={row.party_type === "operator" ? "TCCL ID" : "Code"} value={row.party_code} />}
              <InlineField label="Problem" value={row.problem} />
              {row.notes && <InlineField label="Notes" value={row.notes} />}
            </DetailFieldGrid>
          </SectionCard>

          {row.replacement_unit_id && (
            <SectionCard title="Replacement given">
              <DetailFieldGrid cols={2}>
                <InlineField label="Unit" display={
                  <Link className="text-primary hover:underline" to={`/machines/${row.replacement_unit_id}`}>{row.replacement_code}</Link>
                } />
                <InlineField label="Serial" value={row.replacement_serial} />
              </DetailFieldGrid>
            </SectionCard>
          )}
        </div>
      </div>

      {step && (
        <ServiceStepDialog
          open={!!step}
          onOpenChange={(v) => { if (!v) setStep(null); }}
          step={step}
          serviceCase={row}
          initialOutcome={outcome}
          onDone={() => { setStep(null); void load(); }}
        />
      )}
    </RecordDetailPage>
  );
}
