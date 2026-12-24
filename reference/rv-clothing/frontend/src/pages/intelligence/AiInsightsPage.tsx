import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Info,
  Lightbulb,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import { FigureRow, Screen } from "@/components/erp/Screen";
import { Panel } from "@/components/erp/Panel";
import { NoAccess } from "@/components/NoAccess";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/contexts/AuthContext";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { formatDateTime, inr } from "@/lib/format";
import {
  fmtFigure,
  type AreaInfo,
  type DataCard,
  type InsightItem,
  type InsightsResult,
  type Signal,
} from "@/lib/intelligence";

interface InsightsResponse {
  ai: boolean;
  areas: AreaInfo[];
  saved: Record<string, InsightsResult>;
  signals: Signal[];
  snapshot: DataCard | null;
}

const SIGNAL_STYLES: Record<Signal["level"], { label: string; border: string; badge: string; icon: typeof AlertTriangle }> = {
  critical: {
    label: "Urgent",
    border: "border-destructive/30 bg-destructive/5",
    badge: "bg-destructive/15 text-destructive",
    icon: AlertTriangle,
  },
  warning: {
    label: "Look at this",
    border: "border-warning/30 bg-warning/5",
    badge: "bg-warning/15 text-warning",
    icon: AlertTriangle,
  },
  info: {
    label: "Note",
    border: "border-primary/30 bg-primary/5",
    badge: "bg-primary/15 text-primary",
    icon: Info,
  },
  good: {
    label: "Good",
    border: "border-success/30 bg-success/5",
    badge: "bg-success/15 text-success",
    icon: CheckCircle2,
  },
};

export default function AiInsightsPage() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const allowed = can("ai.use") || can("reports.view");
  const [data, setData] = useState<InsightsResponse | null>(null);
  const [activeArea, setActiveArea] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<{ kind: string; item: InsightItem } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await api.get<InsightsResponse>("/intelligence/insights");
      const r = res.data;
      setData(r);
      const firstAllowed = r.areas.find((a) => a.allowed)?.key || "";
      setActiveArea((prev) => (prev && r.areas.some((a) => a.key === prev && a.allowed) ? prev : firstAllowed));
    } catch (e) {
      setError(errorMessage(e, "Failed to load insights"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (allowed) void load();
  }, [allowed, load]);

  if (!allowed) return <NoAccess />;

  const generateArea = async (area: string, force = true) => {
    if (!area || generating) return;
    setGenerating(area);
    setError("");
    try {
      const res = await api.post<InsightsResult>("/intelligence/insights", { area, force });
      setData((prev) =>
        prev
          ? {
              ...prev,
              saved: {
                ...prev.saved,
                [area]: res.data,
              },
            }
          : prev,
      );
    } catch (e) {
      setError(errorMessage(e, "Could not generate insights right now"));
    } finally {
      setGenerating(null);
    }
  };

  const allowedAreas = (data?.areas || []).filter((a) => a.allowed);
  const currentArea = allowedAreas.find((a) => a.key === activeArea) || allowedAreas[0];
  const currentInsight = currentArea ? data?.saved?.[currentArea.key] : undefined;
  const snapshotFigures = Object.entries(data?.snapshot?.figures || {}).slice(0, 6);

  return (
    <Screen
      code="AI-02"
      title="Insights"
      description="What needs attention in sales, stock, cutting, work cards, schools and accounts. Every amount comes from your own records."
      actions={
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          {can("ai.use") && (
            <Button variant="outline" onClick={() => navigate("/intelligence/chat")}>
              <Bot className="mr-1.5 h-4 w-4" />
              Ask AI Chat
            </Button>
          )}
          {currentArea && (
            <Button
              disabled={Boolean(generating)}
              onClick={() => void generateArea(currentArea.key, true)}
            >
              {generating === currentArea.key ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="mr-1.5 h-4 w-4" />
              )}
              {currentInsight ? `Refresh ${currentArea.label}` : `Analyse ${currentArea.label}`}
            </Button>
          )}
        </div>
      }
    >
      {error && (
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="flex items-center gap-2 py-12 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
          Loading…
        </div>
      ) : (
        <div className="space-y-5">
          {snapshotFigures.length > 0 && (
            <FigureRow items={snapshotFigures.map(([k, v]) => ({ label: k, value: typeof v === "number" && data?.snapshot?.formats?.[k] === "money" ? inr(v) : fmtFigure(k, v, data?.snapshot?.formats) }))} />
          )}

          <Panel title="Today" subtitle="From your stock, cutting, work cards, schools and dues" icon={Sparkles}
            action={<Button variant="outline" size="sm" onClick={() => void load()}><RefreshCw className="h-4 w-4" /> Check again</Button>}>
              <div className="grid gap-2.5 md:grid-cols-2 lg:grid-cols-3">
                {(data?.signals || []).map((s, idx) => {
                  const st = SIGNAL_STYLES[s.level] || SIGNAL_STYLES.info;
                  const Icon = st.icon;
                  return (
                    <div
                      key={`${s.title}-${idx}`}
                      onClick={s.to ? () => navigate(s.to!) : undefined}
                      className={`rounded-xl border p-3 transition-colors ${st.border} ${
                        s.to ? "cursor-pointer hover:opacity-90" : ""
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${st.badge}`}>
                          <Icon className="h-3 w-3" />
                          {st.label}
                        </span>
                        {s.to && <ArrowUpRight className="h-3.5 w-3.5 text-muted-foreground" />}
                      </div>
                      <div className="mt-2 text-sm font-semibold">{s.title}</div>
                      <div className="mt-0.5 text-xs text-muted-foreground leading-relaxed">{s.detail}</div>
                    </div>
                  );
                })}
              </div>
          </Panel>

          {allowedAreas.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {allowedAreas.map((a) => {
                  const active = currentArea?.key === a.key;
                  const hasSaved = Boolean(data?.saved?.[a.key]);
                  return (
                    <button
                      key={a.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setActiveArea(a.key)}
                      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                        active
                          ? "border-primary bg-primary font-semibold text-primary-foreground shadow-sm"
                          : "border-input bg-card font-medium text-foreground hover:border-primary/50 hover:bg-muted"
                      }`}
                    >
                      <span>{a.label}</span>
                      {hasSaved && (
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            active ? "bg-primary-foreground" : "bg-success"
                          }`}
                        />
                      )}
                    </button>
                  );
                })}
              </div>

              {currentArea && (
                <Panel icon={Lightbulb} subtitle={currentArea.description}
                  title={<span className="flex flex-wrap items-center gap-2">
                          {currentArea.label}
                          {currentInsight?.checked && (
                            <Badge variant="outline" className="text-xs gap-1">
                              <ShieldCheck className="h-3 w-3 text-success" />
                              Amounts checked with your records
                            </Badge>
                          )}
                          {currentInsight?.plain && (
                            <Badge variant="secondary" className="text-xs">
                              Without AI
                            </Badge>
                          )}
                        </span>}
                  action={<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        {currentInsight?.generatedAt && (
                          <span>Updated {formatDateTime(currentInsight.generatedAt)}</span>
                        )}
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={Boolean(generating)}
                          onClick={() => void generateArea(currentArea.key, true)}
                        >
                          {generating === currentArea.key ? (
                            <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <RefreshCw className="mr-1 h-3.5 w-3.5" />
                          )}
                          {currentInsight ? "Make again" : "Make now"}
                        </Button>
                      </div>}>

                    {!currentInsight ? (
                      <div className="py-8 text-center space-y-2">
                        <p className="text-xs text-muted-foreground">
                          Nothing for <strong>{currentArea.label}</strong> yet today.
                        </p>
                        <Button
                          size="sm"
                          disabled={Boolean(generating)}
                          onClick={() => void generateArea(currentArea.key, false)}
                        >
                          {generating === currentArea.key ? (
                            <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                          ) : (
                            <Sparkles className="mr-1.5 h-4 w-4" />
                          )}
                          Analyse {currentArea.label}
                        </Button>
                      </div>
                    ) : (
                      <div className="space-y-4">
                        {currentInsight.headline && (
                          <div className="rounded-xl border bg-primary/5 px-3.5 py-2.5 text-sm font-medium">
                            {currentInsight.headline}
                          </div>
                        )}
                        {currentInsight.note && (
                          <div className="text-xs text-muted-foreground">{currentInsight.note}</div>
                        )}

                        <div className="grid gap-4 md:grid-cols-2">
                          <InsightSection
                            title="What needs attention now"
                            icon={AlertTriangle}
                            badgeClass="text-destructive"
                            items={currentInsight.criticalIssues || []}
                            onSelect={(item) => setSelected({ kind: "Needs attention", item })}
                          />
                          <InsightSection
                            title="What to do"
                            icon={CheckCircle2}
                            badgeClass="text-success"
                            items={currentInsight.recommendations || []}
                            onSelect={(item) => setSelected({ kind: "Recommendation", item })}
                          />
                          <InsightSection
                            title="Ways to improve"
                            icon={Lightbulb}
                            badgeClass="text-warning"
                            items={currentInsight.improvements || []}
                            onSelect={(item) => setSelected({ kind: "Improvement", item })}
                          />
                          <InsightSection
                            title="Numbers to watch"
                            icon={TrendingUp}
                            badgeClass="text-primary"
                            items={currentInsight.performanceMetrics || []}
                            onSelect={(item) => setSelected({ kind: "Number to watch", item })}
                          />
                        </div>
                      </div>
                    )}
                </Panel>
              )}
            </div>
          )}
        </div>
      )}

      <Dialog open={Boolean(selected)} onOpenChange={(o) => !o && setSelected(null)}>
        <DialogContent className="max-w-lg">
          {selected && (
            <>
              <DialogHeader>
                <div className="text-xs text-muted-foreground">
                  {selected.kind}
                </div>
                <DialogTitle className="text-base">{selected.item.title}</DialogTitle>
              </DialogHeader>
              <div className="space-y-3 text-sm leading-relaxed">
                <p className="text-sm text-foreground">{selected.item.detail}</p>

                {selected.item.mitigation?.steps && selected.item.mitigation.steps.length > 0 && (
                  <div className="space-y-1">
                    <div className="font-semibold">Steps to take this week:</div>
                    <ul className="list-disc pl-4 space-y-1">
                      {selected.item.mitigation.steps.map((st, i) => (
                        <li key={i}>{st}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <FieldRows
                  rows={[
                    ["What should improve", selected.item.mitigation?.expected_outcome],
                    ["When", selected.item.mitigation?.timeline],
                    ["Effort", selected.item.mitigation?.cost_effort],
                    ["How serious", selected.item.mitigation?.severity],
                    ["If we do nothing", selected.item.mitigation?.impact_if_ignored],
                  ]}
                />

                {selected.item.improvement?.suggestions && selected.item.improvement.suggestions.length > 0 && (
                  <div className="space-y-1">
                    <div className="font-semibold">Suggestions:</div>
                    <ul className="list-disc pl-4 space-y-1">
                      {selected.item.improvement.suggestions.map((st, i) => (
                        <li key={i}>{st}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <FieldRows
                  rows={[
                    ["If we do this", selected.item.improvement?.performance_impact?.if_we_do],
                    ["Then it improves", selected.item.improvement?.performance_impact?.then_improves],
                    ["By about", selected.item.improvement?.performance_impact?.by_percentage],
                    ["Before", selected.item.improvement?.before_after?.before],
                    ["After", selected.item.improvement?.before_after?.after],
                    ["When", selected.item.improvement?.timeline],
                  ]}
                />

                {selected.item.metric && (
                  <div className="grid grid-cols-2 gap-2 rounded-lg border bg-muted/30 p-2.5">
                    {selected.item.metric.current_value && (
                      <div>
                        <div className="text-xs text-muted-foreground">Current</div>
                        <div className="font-semibold">{selected.item.metric.current_value}</div>
                      </div>
                    )}
                    {selected.item.metric.target_value && (
                      <div>
                        <div className="text-xs text-muted-foreground">Target</div>
                        <div className="font-semibold">{selected.item.metric.target_value}</div>
                      </div>
                    )}
                    {selected.item.metric.trend && (
                      <div>
                        <div className="text-xs text-muted-foreground">Trend</div>
                        <div className="font-semibold capitalize">{selected.item.metric.trend}</div>
                      </div>
                    )}
                  </div>
                )}
                {selected.item.metric?.how_to_improve && selected.item.metric.how_to_improve.length > 0 && (
                  <div className="space-y-1">
                    <div className="font-semibold">How to improve it:</div>
                    <ul className="list-disc pl-4 space-y-1">
                      {selected.item.metric.how_to_improve.map((st, i) => (
                        <li key={i}>{st}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <FieldRows
                  rows={[
                    ["If we do this", selected.item.metric?.projected_impact?.if_we_do],
                    ["Then the figure becomes", selected.item.metric?.projected_impact?.metric_becomes],
                    ["Other benefits", selected.item.metric?.projected_impact?.additional_benefits],
                    ["When", selected.item.metric?.projected_timeline],
                  ]}
                />
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </Screen>
  );
}

function InsightSection({
  title,
  icon: Icon,
  badgeClass,
  items,
  onSelect,
}: {
  title: string;
  icon: typeof AlertTriangle;
  badgeClass: string;
  items: InsightItem[];
  onSelect: (item: InsightItem) => void;
}) {
  if (!items.length) return null;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5 text-xs font-semibold">
        <Icon className={`h-3.5 w-3.5 ${badgeClass}`} />
        <span>{title}</span>
      </div>
      <div className="space-y-2">
        {items.map((it, idx) => (
          <div
            key={idx}
            onClick={() => onSelect(it)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(it); } }}
            className="cursor-pointer rounded-xl border bg-card p-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <div className="text-sm font-semibold">{it.title}</div>
            <div className="mt-1 text-xs text-muted-foreground leading-relaxed">{it.detail}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Label : text rows for the structured fields the AI may add to an insight; empty ones are not drawn. */
function FieldRows({ rows }: { rows: [string, string | undefined][] }) {
  const shown = rows.filter(([, v]) => !!v && v.trim() !== "");
  if (!shown.length) return null;
  return (
    <dl className="space-y-1">
      {shown.map(([label, value]) => (
        <div key={label} className="flex gap-2">
          <dt className="w-32 shrink-0 text-muted-foreground">{label}</dt>
          <dd className="text-foreground">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
