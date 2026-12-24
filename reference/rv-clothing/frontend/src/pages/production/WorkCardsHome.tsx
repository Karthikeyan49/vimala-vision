import { GraduationCap } from "lucide-react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { FilterSelect } from "@/components/FilterSelect";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { ListTabs } from "@/components/raymond/ListTabs";
import { StatusBadge } from "@/components/StatusBadge";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { listFetcher } from "@/lib/api/admin";
import { formatDate } from "@/lib/format";
import { qty } from "@/lib/units";
import type { BatchRow } from "@/pages/jobwork/jobwork";
import type { CountsSummary } from "@/types/common";
import WorkOrders from "./WorkOrders";
import Challans from "./Challans";
import { StartProduction } from "./StartProduction";
import { ProductionHome, ProductionLegacyRedirect } from "./ProductionPanel";

export function ChallansRedirect() { return <ProductionLegacyRedirect to="/production/work-orders" section="challans" />; }

const BATCH_TABS = [
  { value: "", label: "All" },
  { value: "open", label: "Open" },
  { value: "closed", label: "Closed" },
  { value: "cancelled", label: "Cancelled" },
] as const;

function BatchesTab({ onOpenBatch }: { onOpenBatch: (batchId: number) => void }) {
  const { schools } = useReference();
  const list = useServerList<BatchRow, CountsSummary>(listFetcher("/production-batches"), {
    defaultSort: "created",
    filterKeys: ["status", "school_id"],
    tabKeys: ["status"],
  });
  const counts = list.summary?.counts ?? {};
  const columns: Column<BatchRow>[] = [
    {
      key: "batch_no",
      label: "Batch",
      sortKey: "batch_no",
      render: (r) => (
        <div data-list-cell="">
          <p>
            <strong>{r.batch_no}</strong>
            <small>{[r.season, r.title].filter(Boolean).join(" · ") || formatDate(r.created_at)}</small>
          </p>
        </div>
      ),
    },
    { key: "school", label: "School", sortKey: "school", render: (r) => r.school_name },
    {
      key: "cards",
      label: "Cards",
      align: "right",
      render: (r) => (
        <span>
          <strong>{r.cards}</strong>
          <small className="block text-xs text-muted-foreground">
            {r.open_cards} open{r.overdue_cards > 0 ? ` · ${r.overdue_cards} late` : ""}
          </small>
        </span>
      ),
    },
    {
      key: "pieces",
      label: "Pieces",
      align: "right",
      render: (r) => <><strong>{qty(r.good_pcs, "pc")}</strong><small className="block text-xs text-muted-foreground">of {qty(r.planned_pcs, "pc")}</small></>,
    },
    { key: "expected", label: "Expected back", render: (r) => (r.expected_return_date ? formatDate(r.expected_return_date) : "—") },
    { key: "status", label: "Status", sortKey: "status", render: (r) => <StatusBadge value={r.status} /> },
  ];

  return (
    <div>
      <ListTabs
        ariaLabel="Batch status"
        value={list.filters.status ?? ""}
        onValueChange={(v) => list.setFilter("status", v)}
        tabs={BATCH_TABS.map((t) => ({ value: t.value, label: t.label, count: t.value ? counts[t.value] : counts.all }))}
      />
      <ListShell
        list={list}
        columns={columns}
        searchPlaceholder="Batch number, school or batch name…"
        onRowClick={(r) => onOpenBatch(r.id)}
        itemLabel="batches"
        mainFilter={
          <FilterSelect
            icon={GraduationCap}
            value={list.filters.school_id}
            onChange={(v) => list.setFilter("school_id", v)}
            allLabel="All schools"
            options={schools.map((s) => ({ value: String(s.id), label: s.name }))}
          />
        }
      />
    </div>
  );
}

export default function WorkCardsHome() {
  const { user } = useAuth();
  const isUnit = user?.role === "job_worker";
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const raw = params.get("section");
  const section = !isUnit && raw === "challans" ? "challans" : !isUnit && raw === "batches" ? "batches" : "cards";
  const tabs = isUnit
    ? [{ value: "cards", label: "Work Cards", group: "Daily work" }]
    : [
        { value: "cards", label: "Work Cards", group: "Daily work" },
        { value: "batches", label: "Batches", group: "Daily work" },
        { value: "challans", label: "Job-Work Challans", group: "Dispatch & returns" },
      ];
  return (
    <ProductionHome code="PR-02" title="Work Cards" subtitle="From the cloth given out to the pieces back" description="Give material to a unit, follow its stages, take the finished pieces in and close the card." actions={<StartProduction variant="outline" />}>
      <ListTabs ariaLabel="Work card registers" value={section} tabs={tabs} onValueChange={(v) => setParams({ section: v })} />
      {section === "challans" ? <Challans embedded /> : section === "batches" ? <BatchesTab onOpenBatch={(id) => navigate(`/production/work-orders?batch_id=${id}`)} /> : <WorkOrders embedded />}
    </ProductionHome>
  );
}
