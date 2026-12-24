import { apiFetch } from "@/lib/api/client";
import type { SignedInDevice } from "@/types/session";

/** The caller's own signed-in devices (max 2 per login, checklist 2.5). */
export const sessionsApi = {
  list: () =>
    apiFetch<{ data: { limit: number; devices: SignedInDevice[] } }>("/auth/sessions", { skipCache: true }),
  signOut: (id: number) => apiFetch<void>(`/auth/sessions/${id}`, { method: "DELETE" }),
};
