import { useEffect } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

/**
 * A list whose records open on their own page: an old `?open=<id>` link (the Approvals inbox, a saved form that
 * returns to its list, a notification) goes straight to that record's page instead.
 *
 *     useOpenRedirect((id) => `/purchase/requisitions/${id}`);
 *
 * It navigates one tick later: a list often sets its own default filter (a counter, a location) in an effect on
 * first load, which rewrites the URL; going last means the record's page is where the person ends up.
 */
export function useOpenRedirect(detailPath: (id: number) => string): void {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const raw = params.get("open");
  useEffect(() => {
    const id = Number(raw);
    if (!raw || !(id > 0)) return;
    const t = window.setTimeout(() => navigate(detailPath(id), { replace: true }), 0);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raw]);
}
