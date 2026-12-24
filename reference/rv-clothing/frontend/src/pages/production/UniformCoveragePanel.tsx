import { Link } from "react-router-dom";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { Panel } from "@/components/erp/Panel";
import { MiniTable } from "@/components/erp/RecordDrawer";
import { GENDER_LABEL } from "./planTypes";
import type { UniformCoverage } from "./readinessHelpers";

/**
 * SJ-3: Uniform coverage panel — shows every uniform item for the school (covered, partly covered, or missing a
 * pattern with a prefilled Add pattern link), plus classes/genders with students who have nothing planned.
 */
export function UniformCoveragePanel({
  coverage,
  schoolId,
  showStudentTable = false,
}: {
  coverage: UniformCoverage | null | undefined;
  schoolId: number;
  showStudentTable?: boolean;
}) {
  if (!coverage) return null;
  return (
    <Panel title="Uniform coverage" action={<UniformLink schoolId={schoolId} />}>
      <UniformCoverageBody coverage={coverage} showStudentTable={showStudentTable} />
    </Panel>
  );
}

export const UniformLink = ({ schoolId }: { schoolId: number }) => (
  <Link className="text-xs font-medium text-primary hover:underline" to={`/schools/setup/${schoolId}`}>Edit school uniform →</Link>
);

/** The same facts without their box: a form has its own cards. */
export function UniformCoverageBody({ coverage, showStudentTable = false }: { coverage: UniformCoverage; showStudentTable?: boolean }) {
  const hasAlerts =
    !coverage.has_uniform ||
    coverage.gaps.length > 0 ||
    coverage.partial.length > 0 ||
    coverage.uncovered_students.length > 0;

  return (
      <div className="space-y-3">
        {!coverage.has_uniform && coverage.no_uniform_notice && (
          <div role="status" className="flex items-start gap-2 rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm text-foreground">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              {coverage.no_uniform_notice.message}{" "}
              {coverage.no_uniform_notice.to && (
                <Link className="font-semibold underline hover:text-foreground" to={coverage.no_uniform_notice.to}>
                  {coverage.no_uniform_notice.action_label ?? "Set the uniform"} →
                </Link>
              )}
            </span>
          </div>
        )}

        {coverage.has_uniform && (
          <>
            {(coverage.gaps.length > 0 || coverage.partial.length > 0) && (
              <div className="flex items-start gap-2 rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm text-foreground">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <ul className="space-y-1">
                  {coverage.gaps.map((g) => (
                    <li key={g.key}>
                      {g.message}
                      {g.to && (
                        <Link className="ml-1.5 font-semibold underline hover:text-foreground" to={g.to}>
                          {g.action_label ?? "Add pattern"} →
                        </Link>
                      )}
                    </li>
                  ))}
                  {coverage.partial.map((p) => (
                    <li key={p.key}>
                      {p.message}
                      {p.to && (
                        <Link className="ml-1.5 font-semibold underline hover:text-foreground" to={p.to}>
                          {p.action_label ?? "Add pattern"} →
                        </Link>
                      )}
                      {p.pattern_to && (
                        <Link className="ml-2 font-medium underline hover:text-foreground" to={p.pattern_to}>
                          Open pattern →
                        </Link>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <MiniTable
              rows={coverage.lines}
              empty="No uniform lines"
              columns={[
                {
                  label: "Garment",
                  render: (r) => (
                    <span>
                      <strong>{r.item_name}</strong>
                      <span className="block font-mono text-[11px] text-muted-foreground">{r.item_sku}</span>
                    </span>
                  ),
                },
                { label: "Classes", render: (r) => r.classes_text || "All classes" },
                { label: "Worn by", render: (r) => GENDER_LABEL[r.gender] },
                { label: "Sets", align: "right", render: (r) => r.sets_per_student },
                { label: "Buy it", align: "right", render: (r) => `${r.buy_pct ?? 100} of 100` },
                { label: "Season", render: (r) => <span className="text-xs text-muted-foreground">{r.season_label}</span> },
                {
                  label: "Coverage",
                  render: (r) =>
                    r.status === "covered" ? (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-success">
                        <CheckCircle2 className="h-3.5 w-3.5" /> Covered
                      </span>
                    ) : r.status === "bought" ? (
                      <span className="text-xs font-medium text-success">Bought ready-made</span>
                    ) : r.status === "partial" ? (
                      <span className="text-xs font-medium text-warning">Partly covered</span>
                    ) : (
                      <span className="text-xs font-medium text-warning">No pattern</span>
                    ),
                },
                {
                  label: "",
                  align: "right",
                  render: (r) =>
                    r.add_pattern_to ? (
                      <Link className="text-xs font-semibold text-primary hover:underline" to={r.add_pattern_to}>
                        Add pattern →
                      </Link>
                    ) : r.pattern_to ? (
                      <Link className="text-xs text-primary hover:underline" to={r.pattern_to}>
                        Pattern
                      </Link>
                    ) : null,
                },
              ]}
            />
          </>
        )}

        {coverage.uncovered_students.length > 0 && (
          <div className="flex items-start gap-2 rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm text-foreground">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="space-y-1">
              <p className="font-medium">Students with nothing planned</p>
              <ul className="space-y-0.5">
                {coverage.uncovered_students.map((u) => (
                  <li key={u.key}>{u.message}</li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {showStudentTable && coverage.student_coverage.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">Planned garments by class and gender</p>
            <MiniTable
              rows={coverage.student_coverage}
              empty="No strength entered"
              columns={[
                { label: "Class", render: (r) => r.class_name },
                { label: "Gender", render: (r) => (r.gender === "boys" ? "Boys" : "Girls") },
                { label: "Students", align: "right", render: (r) => r.students },
                {
                  label: "Garments planned",
                  render: (r) =>
                    r.garments.length > 0 ? (
                      <span className="text-xs">{r.garments.join(", ")}</span>
                    ) : (
                      <span className="text-xs font-medium text-warning">Nothing is planned</span>
                    ),
                },
              ]}
            />
          </div>
        )}

        {!hasAlerts && (
          <p className="flex items-center gap-1.5 text-xs text-success">
            <CheckCircle2 className="h-3.5 w-3.5" /> {coverage.summary}
          </p>
        )}
      </div>
  );
}
