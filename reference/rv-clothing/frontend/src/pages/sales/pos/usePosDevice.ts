import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api/admin";
import { errorMessage, isApiError } from "@/lib/api/errors";
import { catalogAfterSale } from "@/lib/pos/bill";
import { posStore, type BillLine, type PosCatalog, type PosDevice } from "@/lib/pos/store";

/** Which counter this browser is, its saved item list (fetched again when the network is there) and its open shift. */
export function usePosDevice(online: boolean) {
  const [device, setDevice] = useState<PosDevice | null>(() => posStore.device());
  const [catalog, setCatalog] = useState<PosCatalog | null>(() => (device ? posStore.catalog(device.id) : null));
  const [shift, setShift] = useState<PosCatalog["shift"]>(() => (device ? posStore.shift(device.id) ?? catalog?.shift : null));
  const [loading, setLoading] = useState(false);
  const current = useRef(device?.id);
  current.current = device?.id;

  const refreshCatalog = useCallback(async (d: PosDevice) => {
    setLoading(true);
    try {
      const r = await api.get<PosCatalog>("/pos/catalog", { device_id: d.id });
      if (current.current !== d.id) return;   // the counter was switched while it loaded
      if (!posStore.setCatalog(d.id, r.data)) toast.warning("Could not save the new item list for offline use.");
      setCatalog(r.data);
      if (!posStore.setDevice({ ...d, ...r.data.device })) toast.warning("Could not save the new counter settings.");
      setDevice({ ...d, ...r.data.device });
    } catch (e) {
      if (isApiError(e) && (e.status === 403 || e.status === 404)) toast.error(errorMessage(e));
      else toast.warning("Working from the saved item list — could not refresh it now.");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { if (device && online) void refreshCatalog(device); }, [device?.id, online]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Set this browser up as a counter, or (null) let it go. */
  const choose = useCallback((d: PosDevice | null) => {
    if (!posStore.setDevice(d)) { toast.error("Could not save this counter on the device."); return; }
    setDevice(d);
    if (d) { setCatalog(posStore.catalog(d.id)); setShift(posStore.shift(d.id)); }
  }, []);
  /** Lower the saved stock by these lines (bills that went to the queue outside the sale screen). */
  const sold = useCallback((lines: BillLine[]) => {
    const c = current.current ? posStore.catalog(current.current) : null;
    if (!c) return;
    const next = catalogAfterSale(c, lines);
    if (!posStore.setCatalog(current.current!, next)) toast.warning("Could not update the saved stock.");
    setCatalog(next);
  }, []);
  return { sold, device, catalog, setCatalog, shift, setShift, loading, refreshCatalog, choose };
}
