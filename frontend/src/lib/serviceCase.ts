import type {
  ServiceCaseOutcome,
  ServiceCaseStatus,
  ServiceResult,
  ServiceStep,
} from "@/types/mptv/serviceCases";

/** Where a case is, in the words the desk uses. */
export const STAGE_LABEL: Record<ServiceCaseStatus, string> = {
  received:   "Received",
  at_service: "At service centre",
  serviced:   "Back from service",
  closed:     "Closed",
};

export const STAGE_CLASS: Record<ServiceCaseStatus, string> = {
  received:   "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400",
  at_service: "bg-status-processing/10 text-status-processing border-status-processing/20",
  serviced:   "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/10 dark:text-sky-400",
  closed:     "bg-gray-100 text-gray-500 border-gray-200",
};

export const OUTCOME_LABEL: Record<ServiceCaseOutcome, string> = {
  delivered: "Handed back",
  restocked: "Back in stock",
  old_stock: "Moved to Old stock",
  scrapped:  "Scrapped",
};

export const RESULT_LABEL: Record<ServiceResult, string> = {
  repaired:       "Repaired",
  replaced:       "Replaced by the service centre",
  not_repairable: "Not repairable",
};

/** One turn on the case timeline. */
export const STEP_LABEL: Record<ServiceStep, string> = {
  received:    "Received into inventory",
  sent:        "Sent to service (outward)",
  back:        "Back from service (inward)",
  replacement: "Replacement handed over",
  delivered:   "Handed back",
  restocked:   "Put back in sellable stock",
  old_stock:   "Moved to Old stock",
  scrapped:    "Scrapped",
};

/** What the next press on an open case is, for the list's "next step" hint. */
export function nextStepHint(status: ServiceCaseStatus): string {
  return status === "received"   ? "Send to service"
       : status === "at_service" ? "Waiting for it to come back"
       : status === "serviced"   ? "Hand back or decide"
       : "";
}
