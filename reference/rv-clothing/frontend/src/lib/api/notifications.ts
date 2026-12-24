import { apiFetch } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/common";

/** One alert on the bell — a live condition, derived by the server on every poll. */
export interface AppNotification {
  /** Names the condition (e.g. "overdue:14", "arriving:7:late"); what read/clear are recorded against. */
  key: string;
  type: string;
  title: string;
  message: string;
  /** Where clicking it goes. */
  link: string;
  /** Shop-local "YYYY-MM-DDTHH:MM:SS". */
  time: string;
  read: boolean;
}

// The bell's own writes change nothing any other screen shows: invalidate nothing.
const put = (path: string, body: unknown) =>
  apiFetch(path, { method: "PUT", body: JSON.stringify(body), invalidates: [] });

export const notificationsApi = {
  // Never from the GET cache: a poll that can be answered from a 60-second-old copy is not a poll.
  list: () => apiFetch<ApiEnvelope<AppNotification[]>>("/notifications", { skipCache: true }),
  read: (key: string) => put("/notifications/read", { key }),
  readAll: (keys: string[]) => put("/notifications/read-all", { keys }),
  clearAll: (keys: string[]) => put("/notifications/clear-all", { keys }),
};
