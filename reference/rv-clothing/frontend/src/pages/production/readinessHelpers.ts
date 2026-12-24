import { useEffect, useState } from "react";
import { api } from "@/lib/api/admin";

export interface ReadinessIssue {
  key: string;
  message: string;
  action_label?: string;
  to?: string;
  severity?: "error" | "warn";
}

export interface UniformCoverageLine {
  id: number;
  item_id: number;
  item_name: string;
  item_sku: string;
  classes: string[];
  classes_text: string | null;
  gender: "boys" | "girls" | "both";
  sets_per_student: number;
  season: string | null;
  season_label: string;
  status: "covered" | "partial" | "missing" | "bought";
  buy_pct?: number;
  covered_classes: string[];
  missing_classes: string[];
  missing_students: number;
  message: string | null;
  add_pattern_to: string | null;
  pattern_to: string | null;
}

export interface UniformCoverageGap extends ReadinessIssue {
  item_id: number;
  item_name: string;
  classes: string[];
  classes_text: string;
  gender: "boys" | "girls" | "both";
  missing_students: number;
}

export interface UniformCoveragePartial extends ReadinessIssue {
  item_id: number;
  item_name: string;
  covered_classes: string[];
  missing_classes: string[];
  gender: "boys" | "girls" | "both";
  missing_students: number;
  pattern_to?: string | null;
}

export interface StudentCoverageRow {
  class_label: string;
  class_name: string;
  gender: "boys" | "girls";
  students: number;
  garments: string[];
  covered: boolean;
}

export interface UncoveredStudent extends ReadinessIssue {
  class_label: string;
  class_name: string;
  gender: "boys" | "girls";
  students: number;
}

export interface UniformCoverage {
  has_uniform: boolean;
  no_uniform_notice: ReadinessIssue | null;
  lines: UniformCoverageLine[];
  gaps: UniformCoverageGap[];
  partial: UniformCoveragePartial[];
  student_coverage: StudentCoverageRow[];
  uncovered_students: UncoveredStudent[];
  covered_count: number;
  total_count: number;
  summary: string;
}

export interface PlanReadiness {
  school_id: number;
  season: string;
  active_patterns: number;
  ready_patterns: number;
  patterns_without_groups: { id: number; code: string; name: string }[];
  patterns_without_sizes: { id: number; code: string; name: string }[];
  has_strength: boolean;
  strength_classes: number;
  strength_students: number;
  has_sales: boolean;
  quota_lines_count: number;
  can_plan: boolean;
  missing: string[];
  issues?: ReadinessIssue[];
  wearer_mismatches?: ReadinessIssue[];
  wearer_missing?: ReadinessIssue[];
  class_range_warnings?: ReadinessIssue[];
  fabric_mismatches?: ReadinessIssue[];
  uniform_coverage?: UniformCoverage | null;
  warnings?: ReadinessIssue[];
}

export interface WorkOrderReadiness {
  units_count: number;
  output_item_id: number | null;
  item_type: string | null;
  item_name: string | null;
  school_id: number | null;
  unit_location_id: number | null;
  work_type: "in_house" | "job_work" | null;
  issue_kind: "fabric" | "cut_pieces" | "goods";
  active_sizes: number;
  has_sizes: boolean;
  patterns_count: number;
  has_pattern_for_school: boolean;
  has_bom: boolean;
  missing_bom_sizes: string[];
  has_kit_metres: boolean;
  has_fabric_standard: boolean;
  trims_count: number;
  has_trims: boolean;
  has_stage_wages: boolean;
  has_job_rate: boolean;
  has_rate_for_place: boolean;
  can_save: boolean;
  missing: string[];
  issues: ReadinessIssue[];
}

/**
 * Fetch readiness without stale-data flashes: resets immediately when the query key changes,
 * and returns null while loading or when an unrelated test mock returns an array.
 */
export function useReadinessFetch<T extends object>(
  path: string | null,
  params?: Record<string, string | number | boolean | undefined | null>,
  refreshKey?: string | number,
) {
  const key = path ? `${path}|${JSON.stringify(params ?? {})}|${refreshKey ?? ""}` : "";
  const [state, setState] = useState<{ key: string; data: T | null; loading: boolean }>({
    key: "",
    data: null,
    loading: false,
  });

  useEffect(() => {
    if (!path) {
      setState({ key: "", data: null, loading: false });
      return;
    }
    let alive = true;
    setState({ key, data: null, loading: true });
    api
      .get<T>(path, params as never)
      .then((res) => {
        if (!alive) return;
        const d = res?.data;
        const validObj = d && typeof d === "object" && !Array.isArray(d) ? d : null;
        setState({ key, data: validObj, loading: false });
      })
      .catch(() => {
        if (alive) setState({ key, data: null, loading: false });
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const settled = state.key === key && !state.loading;
  return {
    data: settled ? state.data : null,
    loading: Boolean(path) && (state.loading || state.key !== key),
  };
}

export function planIssuesOf(r: PlanReadiness): ReadinessIssue[] {
  if (Array.isArray(r.issues) && r.issues.length > 0) return r.issues;
  const out: ReadinessIssue[] = [];
  if (r.active_patterns === 0) {
    out.push({
      key: "no_patterns",
      message: "This school has no patterns yet.",
      action_label: "Add patterns",
      to: `/production/setup?section=patterns&school_id=${r.school_id}`,
    });
  } else {
    const seen = new Set<number>();
    for (const p of r.patterns_without_groups ?? []) {
      seen.add(p.id);
      const noSizes = (r.patterns_without_sizes ?? []).some((s) => s.id === p.id);
      out.push({
        key: `pattern_groups_${p.id}`,
        message: noSizes ? `Pattern '${p.name}' has no class groups or sizes.` : `Pattern '${p.name}' has no class groups.`,
        action_label: "Open pattern",
        to: `/production/patterns/${p.id}/edit`,
      });
    }
    for (const p of r.patterns_without_sizes ?? []) {
      if (seen.has(p.id)) continue;
      out.push({
        key: `pattern_sizes_${p.id}`,
        message: `Pattern '${p.name}' has no sizes.`,
        action_label: "Open pattern",
        to: `/production/patterns/${p.id}/edit`,
      });
    }
  }
  if (!r.has_strength) {
    out.push({
      key: "no_strength",
      message: `No student strength for ${r.season}.`,
      action_label: "Enter strength",
      to: `/schools/strength?school_id=${r.school_id}&season=${encodeURIComponent(r.season)}`,
    });
  }
  return out;
}
