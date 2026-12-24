import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import type { ReadinessIssue } from "./readinessHelpers";

export function ReadinessNotice({
  issues,
  readyText,
  action,
  compact = false,
}: {
  issues: ReadinessIssue[];
  readyText?: string | null;
  action?: ReactNode;
  compact?: boolean;
}) {
  if (issues.length > 0) {
    if (compact) {
      return (
        <div role="status" className="flex flex-wrap items-start justify-between gap-2 rounded border border-warning/50 bg-warning/10 px-2.5 py-1.5 text-xs text-foreground">
          <div className="flex min-w-0 flex-1 items-start gap-1.5">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
              {issues.map((issue) => (
                <span key={issue.key}>
                  {issue.message}
                  {issue.to && issue.action_label && (
                    <Link className="ml-1 font-semibold underline hover:text-foreground" to={issue.to}>
                      {issue.action_label} →
                    </Link>
                  )}
                </span>
              ))}
            </div>
          </div>
          {action}
        </div>
      );
    }
    return (
      <div role="status" className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm text-foreground">
        <div className="flex min-w-0 flex-1 gap-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <ul className="space-y-1">
            {issues.map((issue) => (
              <li key={issue.key}>
                {issue.message}
                {issue.to && issue.action_label && (
                  <Link className="ml-1.5 font-semibold underline hover:text-foreground" to={issue.to}>
                    {issue.action_label} →
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
    );
  }

  if (readyText) {
    return (
      <div
        role="status"
        className={
          compact
            ? "flex items-center justify-between gap-2 rounded border border-success/40 bg-success/10 px-2.5 py-1 text-xs text-foreground"
            : "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-success/40 bg-success/10 px-3 py-2 text-sm text-foreground"
        }
      >
        <span className="flex items-center gap-2">
          <CheckCircle2 className={compact ? "h-3.5 w-3.5 shrink-0 text-success" : "h-4 w-4 shrink-0 text-success"} />
          <span>{readyText}</span>
        </span>
        {action}
      </div>
    );
  }

  return null;
}
