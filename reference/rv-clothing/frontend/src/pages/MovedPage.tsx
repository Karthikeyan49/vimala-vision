import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { api } from "@/lib/api/admin";

/** Where each old Master Data page lives now (src/lib/hubs.ts). */
const MOVED: Record<string, string> = {
  "/masters": "/inventory/items",
  "/masters/items": "/inventory/items",
  "/masters/locations": "/inventory/locations",
  "/masters/schools": "/schools/setup",
  "/masters/prices": "/sales/prices",
  "/masters/sets": "/sales/sets",
  "/masters/students": "/sales/students",
  "/masters/staff": "/teams/staff",
};

interface PartyRoles { is_customer: boolean; is_school: boolean; is_institution: boolean; is_supplier: boolean; is_job_worker: boolean }

/**
 * Sends an old address on to the page's new home, keeping the query string. A contact
 * (/party?open=ID, or the old /masters/contacts) opens as a customer in Sales or a vendor in
 * Purchase, whichever it is and this login may see.
 */
export default function MovedPage() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const { can } = useAuth();
  const seesCustomers = can(["sales.view", "accounts.view"]);

  useEffect(() => {
    const to = MOVED[pathname.replace(/\/$/, "")];
    if (to) { navigate(to + search, { replace: true }); return; }
    const fallback = seesCustomers ? "/sales/customers" : "/purchase/vendors";
    const id = Number(new URLSearchParams(search).get("open"));
    if (!(id > 0)) { navigate(fallback + search, { replace: true }); return; }
    let live = true;
    api.get<{ party: PartyRoles }>(`/parties/${id}`)
      .then((r) => {
        const p = r.data.party;
        const customer = p.is_customer || p.is_school || p.is_institution;
        const vendor = p.is_supplier || p.is_job_worker;
        const where = customer && seesCustomers ? "/sales/customers" : vendor ? "/purchase/vendors" : fallback;
        if (live) navigate(where === "/purchase/vendors" ? `/purchase/vendors/${id}` : `${where}?open=${id}`, { replace: true });
      })
      .catch(() => { if (live) navigate(`${fallback}?open=${id}`, { replace: true }); });
    return () => { live = false; };
  }, [pathname, search, navigate, seesCustomers]);

  return <p className="p-6 text-sm text-muted-foreground">Opening…</p>;
}
