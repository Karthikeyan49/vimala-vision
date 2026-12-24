import { apiFetch, BASE_URL, getAuthToken } from "@/lib/api/client";
import type { ApiEnvelope } from "@/types/mptv/common";
import type { AttachedDocument, EmployeeDocuments } from "@/types/mptv/documents";
import { purchaseBase } from "./purchases";

// ── v2 §1.8 / §6.9 — document uploads ───────────────────────────────────────
//
// FormData, not JSON: apiFetch must NOT set Content-Type here or the multipart
// boundary is lost. Passing a FormData body leaves the browser to set it.

export const documentApi = {
  /** Documents filed against a record. */
  entityDocs: (entity: "employees", id: string | number) =>
    apiFetch<ApiEnvelope<EmployeeDocuments>>(`/admin/${entity}/${id}/documents`),
  uploadEntityDoc: (entity: "employees", id: string | number, category: string, file: File) => {
    const fd = new FormData();
    fd.append("category", category);
    fd.append("file", file);
    return apiFetch<ApiEnvelope<EmployeeDocuments>>(`/admin/${entity}/${id}/documents`, { method: "POST", body: fd });
  },
  removeEntityDoc: (entity: "employees", id: string | number, attachmentId: number) =>
    apiFetch<ApiEnvelope<EmployeeDocuments>>(`/admin/${entity}/${id}/documents/${attachmentId}`, { method: "DELETE" }),
  /** Behind a bearer token, so a plain <a href> would 401. See the note above. */
  entityDocBlob: async (entity: "employees", id: string | number, attachmentId: number): Promise<string> => {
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
