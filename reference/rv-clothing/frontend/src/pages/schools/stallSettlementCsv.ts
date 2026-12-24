import { apiBlob } from "@/lib/api/client";

export async function downloadStallSettlementCsv(stallId: number | string, eventNo: string): Promise<void> {
  const blob = await apiBlob(`/stalls/${stallId}/settlement?format=csv`);
  const safeNo = eventNo.replace(/[^A-Za-z0-9._-]+/g, "-") || `stall-${stallId}`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `stall-settlement-${safeNo}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
