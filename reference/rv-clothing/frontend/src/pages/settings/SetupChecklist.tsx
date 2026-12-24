import { Link, useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowRight, CheckCircle2, Circle, ListChecks, RefreshCw, Upload } from "lucide-react";
import { Screen, FigureRow } from "@/components/erp/Screen";
import { SegmentedControl } from "@/components/forms";
import { Panel } from "@/components/erp/Panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { ALL_HUB_TABS } from "@/lib/hubs";

interface ProfileDef { key: string; label: string; description: string }
interface Step {
  key: string; title: string; where: string; url: string; count: number; missing: number; done: boolean; required: boolean; detail: string;
  warnings?: string[]; status?: "ready" | "warning" | "blocked" | "optional";
}
interface Checklist {
  profile?: string;
  profiles?: ProfileDef[];
  steps: Step[];
  done: number;
  total: number;
  blockers_count?: number;
  warnings_count?: number;
  ready?: boolean;
}

const DEFAULT_PROFILES: ProfileDef[] = [
  { key: "all", label: "All flows", description: "Everything, for the whole business" },
  { key: "retail", label: "Retail POS", description: "Shops, counters, pricing, barcodes and opening stock" },
  { key: "manufacturing", label: "Manufacturing", description: "Units, capacity, cutting standards, patterns, stage wages and job cards" },
  { key: "school", label: "Schools", description: "Schools, size charts, student strength, planning formulas and uniforms" },
  { key: "website", label: "Website", description: "Online connectors, fulfilment warehouse, catalog, GST and prices" },
];

/**
 * ST-10 Setup Checklist — profile-aware operational readiness tracker (GA4C-10 / D-39).
 * Separates transaction blockers from non-blocking coverage warnings and links straight to
 * the owning master or setup screen.
 */
export default function SetupChecklist() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const profile = params.get("profile") || "all";
  const queryParams = profile !== "all" ? { profile } : undefined;
  const { data, loading, error, reload } = useFetch<Checklist>("/setup/checklist", queryParams);

  const mayOpen = (url: string) => {
    const base = url.split("?")[0];
    const tab = ALL_HUB_TABS.find((t) => t.url === base || t.also?.includes(base));
    return !tab || can(tab.permission);
  };
  const optional = data ? data.steps.filter((s) => !s.required) : [];
  const blockers = data ? (data.blockers_count ?? Math.max(0, data.total - data.done)) : 0;
  const warningsTotal = data ? (data.warnings_count ?? data.steps.reduce((acc, s) => acc + (s.warnings?.length ?? (s.done && s.missing > 0 ? 1 : 0)), 0)) : 0;
  const profiles = data?.profiles ?? DEFAULT_PROFILES;
  const activeProfile = profiles.find((p) => p.key === profile) ?? profiles[0];

  const setProfile = (next: string) => {
    const p = new URLSearchParams(params);
    if (next === "all") p.delete("profile");
    else p.set("profile", next);
    setParams(p, { replace: true });
  };

  return (
    <Screen code="ST-10" title="Setup Checklist" subtitle="What to fill in before you start work" description="Choose a part of the business. A blocker must be fixed before you start; a warning can wait. Open takes you to the right page."
      actions={<>
        <Button variant="outline" onClick={() => void reload()} disabled={loading}><RefreshCw className="h-4 w-4" /> Check again</Button>
        {can("data.import") && <Button variant="outline" asChild><Link to="/settings/data"><Upload className="h-4 w-4" /> Import from files</Link></Button>}
      </>}>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card p-3">
        <SegmentedControl
          size="sm"
          ariaLabel="Readiness profile"
          value={profile}
          onChange={setProfile}
          options={profiles.map((p) => ({ value: p.key, label: p.label }))}
        />
        {activeProfile && <p className="text-xs text-muted-foreground">{activeProfile.description}</p>}
      </div>

      {error && <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
      {data && <>
        <FigureRow className="sm:grid-cols-4" items={[
          { label: "Required steps done", value: `${data.done} of ${data.total}`, tone: blockers === 0 ? "good" : "warn" },
          { label: "Blockers to fix", value: blockers, tone: blockers === 0 ? "good" : "warn" },
          { label: "Warnings", value: warningsTotal, tone: warningsTotal === 0 ? "good" : "warn" },
          { label: "Optional steps done", value: `${optional.filter((s) => s.done).length} of ${optional.length}` },
        ]} />
        <Panel title="Steps" icon={ListChecks} flush><ol className="divide-y">
          {data.steps.map((s, i) => {
            const hasWarnings = (s.warnings?.length ?? 0) > 0 || (s.done && s.missing > 0);
            const isBlocked = s.required && !s.done;
            return (
              <li key={s.key} className="flex flex-wrap items-start gap-3 px-4 py-3 sm:flex-nowrap sm:items-center">
                {s.done ? (
                  hasWarnings
                    ? <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-warning sm:mt-0" aria-label="Ready with warnings" />
                    : <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success sm:mt-0" aria-label="Done" />
                ) : (
                  <Circle className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground sm:mt-0" aria-label="To do" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 font-medium">
                    <span>{i + 1}. {s.title}</span>
                    {!s.required && <Badge variant="outline" className="text-xs">Optional</Badge>}
                    {isBlocked && <Badge className="bg-destructive/10 text-xs text-destructive hover:bg-destructive/10">Blocker</Badge>}
                    {s.done && hasWarnings && (
                      <Badge className="bg-warning/10 text-xs text-warning hover:bg-warning/10">
                        {s.warnings?.length ? `${s.warnings.length} warning${s.warnings.length === 1 ? "" : "s"}` : `${s.missing} to fix`}
                      </Badge>
                    )}
                    {s.done && !hasWarnings && <Badge className="bg-success/10 text-xs text-success hover:bg-success/10">Ready</Badge>}
                  </div>
                  <p className="text-xs text-muted-foreground">{s.where} · {s.detail}</p>
                  {!!s.warnings?.length && (
                    <ul className="mt-1 space-y-0.5 text-xs text-warning">
                      {s.warnings.map((w) => <li key={w}>• {w}</li>)}
                    </ul>
                  )}
                </div>
                {mayOpen(s.url) && <Button size="sm" variant="outline" asChild><Link to={s.url}>Open <ArrowRight className="h-4 w-4" /></Link></Button>}
              </li>
            );
          })}
        </ol></Panel>
        <p className="text-xs text-muted-foreground">
          Fix every blocker before you start. Warnings show what is not complete yet, such as missing barcodes, HSN and tax rates, school size charts or unit capacity.
          To load many records from a file, use Settings → Data Import &amp; Backup.
        </p>
      </>}
    </Screen>
  );
}
