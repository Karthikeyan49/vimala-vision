import { toast } from "sonner";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { confirmAction } from "@/lib/confirm";

/** Delete a contact (a customer or a vendor). One with transactions is kept for history and deactivated instead. */
export async function removeParty(p: { id: number; name: string }, done: () => void): Promise<void> {
  if (!(await confirmAction({ title: `Delete ${p.name}?`, body: "One with orders, bills or payments is deactivated instead, so its history stays.", confirmLabel: "Delete", destructive: true }))) return;
  try {
    const r = await api.delete<{ kept_for_history: boolean }>(`/parties/${p.id}`);
    toast.success(r.message ?? "Done");
    done();
  } catch (e) { toast.error(errorMessage(e)); }
}
