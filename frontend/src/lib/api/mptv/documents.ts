import { apiFetch, BASE_URL, getAuthToken } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type { AttachedDocument, OperatorDocuments } from "@/types/mptv/documents";
import { purchaseBase } from "./purchases";

// ── v2 §1.8 / §6.9 — document uploads ───────────────────────────────────────
//
// FormData, not JSON: apiFetch must NOT set Content-Type here or the multipart
// boundary is lost. Passing a FormData body leaves the browser to set it.

export const documentApi = {
  operatorDocs: (operatorId: string | number) =>
    apiFetch<ApiEnvelope<OperatorDocuments>>(`/admin/operators/${operatorId}/documents`),
  uploadOperatorDoc: (operatorId: string | number, category: string, file: File) => {
    const fd = new FormData();
    fd.append("category", category);
    fd.append("file", file);
    return apiFetch<ApiEnvelope<OperatorDocuments>>(`/admin/operators/${operatorId}/documents`, { method: "POST", body: fd });
  },
  removeOperatorDoc: (operatorId: string | number, attachmentId: number) =>
    apiFetch<ApiEnvelope<OperatorDocuments>>(`/admin/operators/${operatorId}/documents/${attachmentId}`, { method: "DELETE" }),
  /**
   * The PDF itself, as a blob URL the caller must revoke.
   *
   * Not apiFetch: that parses JSON. And not a bare <a href>, because the file
   * is behind a bearer token — a plain link would hit the endpoint with no
   * Authorization header and get a 401.
   */
  operatorDocBlob: async (operatorId: string | number, attachmentId: number): Promise<string> => {
    const res = await fetch(
      `${BASE_URL}/admin/operators/${operatorId}/documents/${attachmentId}/file`,
      { headers: { Authorization: `Bearer ${getAuthToken() ?? ""}` } },
    );
    if (!res.ok) throw new Error(`Could not open the document (${res.status})`);
    return URL.createObjectURL(await res.blob());
  },

  /*
   * The same four calls, for any entity that files documents.
   *
   * Operators had these first and vehicles and employees now need them
   * identically — the server side is one shared helper (EntityDocuments.php),
   * so the client side is one shared set of calls rather than three copies
   * differing only in a path segment.
   *
   * The operator-specific four above stay as they are: a dozen call sites use
   * them, and renaming those to prove a point is churn, not a fix.
   */
  entityDocs: (entity: "vehicles" | "employees", id: string | number) =>
    apiFetch<ApiEnvelope<OperatorDocuments>>(`/admin/${entity}/${id}/documents`),
  uploadEntityDoc: (entity: "vehicles" | "employees", id: string | number, category: string, file: File) => {
    const fd = new FormData();
    fd.append("category", category);
    fd.append("file", file);
    return apiFetch<ApiEnvelope<OperatorDocuments>>(`/admin/${entity}/${id}/documents`, { method: "POST", body: fd });
  },
  removeEntityDoc: (entity: "vehicles" | "employees", id: string | number, attachmentId: number) =>
    apiFetch<ApiEnvelope<OperatorDocuments>>(`/admin/${entity}/${id}/documents/${attachmentId}`, { method: "DELETE" }),
  /** Behind a bearer token, so a plain <a href> would 401. See the note above. */
  entityDocBlob: async (entity: "vehicles" | "employees", id: string | number, attachmentId: number): Promise<string> => {
    const res = await fetch(
      `${BASE_URL}/admin/${entity}/${id}/documents/${attachmentId}/file`,
      { headers: { Authorization: `Bearer ${getAuthToken() ?? ""}` } },
    );
    if (!res.ok) throw new Error(`Could not open the document (${res.status})`);
    return URL.createObjectURL(await res.blob());
  },

  /**
   * A short Maps link → the long URL it redirects to.
   *
   * Followed on the server: the redirect is cross-origin and Google sends no
   * CORS headers, so the browser cannot read where it goes.
   */
  resolveMapLink: (url: string) =>
    apiFetch<ApiEnvelope<{ url: string }>>(`/admin/geo/resolve?url=${encodeURIComponent(url)}`),

  // A purchase's documents live under whichever stage it is at (migration
  // 205), so they answer to the same grant as the page showing them.
  prDocs: (prId: string | number, stage: "request" | "order" = "request") =>
    apiFetch<ApiEnvelope<AttachedDocument[]>>(`${purchaseBase(stage)}/${prId}/documents`),
  uploadPrDoc: (prId: string | number, file: File, category = "purchase-order", stage: "request" | "order" = "request") => {
    const fd = new FormData();
    fd.append("category", category);
    fd.append("file", file);
    return apiFetch<ApiEnvelope<AttachedDocument[]>>(`${purchaseBase(stage)}/${prId}/documents`, { method: "POST", body: fd });
  },
  removePrDoc: (prId: string | number, attachmentId: number, stage: "request" | "order" = "request") =>
    apiFetch<ApiEnvelope<AttachedDocument[]>>(`${purchaseBase(stage)}/${prId}/documents/${attachmentId}`, { method: "DELETE" }),
};
