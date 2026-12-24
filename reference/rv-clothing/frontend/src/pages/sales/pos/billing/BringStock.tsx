import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useReference } from "@/contexts/ReferenceDataContext";
import { api } from "@/lib/api/admin";
import { newTransferForm, TransferForm } from "@/pages/inventory/Transfers";

interface Balance { totals: { available: number } }

/** "Bring it": the stock transfer form in a pop-up over the bill, with the item, its size, the quantity and both places filled in. */
export default function BringStock({ item, qty, to, onClose }: { item: { id: number; label: string; uom: string }; qty: number; to: number; onClose: () => void }) {
  const { stockLocations } = useReference();
  const [form, setForm] = useState<ReturnType<typeof newTransferForm> | null>(null);
  useEffect(() => {
    if (form || !stockLocations.length) return;
    let live = true;
    const godowns = stockLocations.filter((l) => l.type === "warehouse");
    // The godown that has the most of it; one this login may not look into does not answer.
    void Promise.all(godowns.map((l) => api.get<Balance>("/stock/balance", { variant_id: item.id, location_id: l.id }).then((r) => ({ id: l.id, free: Number(r.data.totals.available) || 0 }), () => ({ id: l.id, free: -1 })))).then((all) => {
      if (live) setForm(newTransferForm(all.sort((a, b) => b.free - a.free)[0]?.id ?? null, { to, variant: item, qty }));
    });
    return () => { live = false; };
  }, [form, stockLocations, item, qty, to]);
  if (!form) return null;
  return <TransferForm form={form} setForm={(f) => { if (f) setForm(f as typeof form); else onClose(); }} onDone={() => toast.info("The pieces count here once the transfer is received.")} />;
}
