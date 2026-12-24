import { useCallback, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Factory } from "lucide-react";
import { Avatar, BigButton, Chips, Empty, HeroAvatar, HeroBar, List, Loading, Pill, Row, SearchBox, shortDate } from "@/components/mobile/Mobile";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { STAGES, STAGE_LABEL, issuedText, stageLabel, type JobRow, type Stage, type UnitSummary } from "./jobwork";

type Filter = "all" | "overdue" | Stage | "closed";

interface JobListSummary {
  counts?: Record<string, number>;
  stage_counts?: Partial<Record<Stage, number>>;
}

/** Unit phone app — Job cards (/unit-app/jobs): server-filtered & paginated list by process stage and search. */
export default function UnitJobs() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const rawOpen = params.get("open");
  useEffect(() => {
    const id = Number(rawOpen);
    if (rawOpen && id > 0) navigate(`/unit-app/jobs/${id}`, { replace: true });
  }, [rawOpen, navigate]);

  const [search, setSearch] = useState(() => params.get("q") ?? "");
  const [debouncedSearch, setDebouncedSearch] = useState(() => params.get("q") ?? "");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 200);
    return () => clearTimeout(t);
  }, [search]);

  const units = useFetch<UnitSummary[]>("/work-orders/unit-summary");
  const rawStage = params.get("stage") ?? "all";
  const show: Filter = (["all", "overdue", "closed", ...STAGES] as readonly string[]).includes(rawStage) ? (rawStage as Filter) : "all";

  const [rows, setRows] = useState<JobRow[]>([]);
  const [summary, setSummary] = useState<JobListSummary | null>(null);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const loadJobs = useCallback(async (targetPage: number, append: boolean) => {
    if (append) setLoadingMore(true);
    else setLoading(true);
    const query: Record<string, string | number> = { per_page: 25, page: targetPage, sort: "expected", dir: "asc" };
    if (debouncedSearch) query.search = debouncedSearch;
    if (show === "all") query.open = 1;
    else if (show === "overdue") { query.open = 1; query.overdue = 1; }
    else if (show === "closed") query.status = "closed";
    else if (show === "done") query.stage = "done";
    else { query.open = 1; query.stage = show; }
    try {
      const res = await api.get<JobRow[]>("/work-orders", query);
      const list = res.data ?? [];
      setRows((prev) => (append ? [...prev, ...list.filter((r) => !prev.some((x) => x.id === r.id))] : list));
      setSummary(((res as unknown as { summary?: JobListSummary }).summary) ?? null);
      setPage(res.pagination?.page ?? targetPage);
      setTotalPages(res.pagination?.total_pages ?? 1);
    } catch {
      if (!append) setRows([]);
    } finally {
      if (append) setLoadingMore(false);
      else setLoading(false);
    }
  }, [show, debouncedSearch]);

  useEffect(() => {
    void loadJobs(1, false);
  }, [loadJobs]);

  const counts = summary?.counts;
  const stageCounts = summary?.stage_counts;
  const openCount = counts ? (counts.released ?? 0) + (counts.fabric_issued ?? 0) + (counts.in_progress ?? 0) + (counts.part_received ?? 0) : undefined;
  const overdueCount = counts?.overdue ?? undefined;

  const chipOptions: { value: Filter; label: string; count?: number }[] = [
    { value: "all", label: "Open", count: openCount },
    ...((overdueCount ?? 0) > 0 || show === "overdue" ? [{ value: "overdue" as Filter, label: "Overdue", count: overdueCount }] : []),
    ...STAGES.map((s) => ({
      value: s as Filter,
      label: STAGE_LABEL[s],
      count: stageCounts?.[s],
    })),
    { value: "closed", label: "Closed", count: counts?.closed },
  ];

  const place = (units.data ?? []).length === 1 ? units.data![0].name : "Work cards";

  return (
    <div className="space-y-3">
      <HeroBar className="mb-4" eyebrow="Production & Job Work" title="Work cards" place={place} right={<HeroAvatar name={user?.name} to="/unit-app/me" />}>
        <SearchBox onHero value={search} onChange={setSearch} placeholder="Search work card, school, garment or pattern" />
      </HeroBar>

      <Chips value={show} onChange={(v) => setParams(v === "all" ? {} : { stage: v }, { replace: true })} options={chipOptions} />

      {loading && !rows.length ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Empty icon={Factory} text={debouncedSearch || show !== "all" ? "No work cards match this stage or search" : "No work cards assigned to this unit yet"} />
      ) : (
        <>
          <List>
            {rows.map((r) => (
              <Row
                key={r.id}
                to={`/unit-app/jobs/${r.id}`}
                avatar={<Avatar name={r.school_name ?? r.style_name} tone={r.overdue ? "danger" : r.age_tone === "warn" ? "warning" : "primary"} />}
                title={`${r.wo_no} · ${r.style_name}`}
                meta={r.age_days !== null ? `${r.age_days}d${r.overdue ? " late" : ""}` : shortDate(r.expected_return_date)}
                sub={[r.school_name, r.pattern_name, r.size_mix, `${r.good_pcs}/${r.planned_pcs} pcs · ${issuedText(r)}`].filter(Boolean).join(" · ")}
                end={<Pill tone={r.overdue ? "danger" : r.current_stage === "done" ? "success" : "primary"}>{stageLabel(r.current_stage)}</Pill>}
              />
            ))}
          </List>
          {page < totalPages && (
            <div className="pt-1">
              <BigButton variant="outline" busy={loadingMore} onClick={() => void loadJobs(page + 1, true)}>
                Load more work cards
              </BigButton>
            </div>
          )}
        </>
      )}
    </div>
  );
}
