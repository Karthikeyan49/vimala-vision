import { useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useScope } from "@/contexts/ScopeContext";
import type { ScopeKey } from "@/lib/scope";

/** A custom-fetch list's filter, with the same URL adoption as useServerList. */
export function useScopedFilter(key: ScopeKey, localValue = ""): readonly [string, (value: string) => void] {
  const { scope, set, active } = useScope();
  const [local, setLocal] = useState(localValue);
  const location = useLocation();
  const navigate = useNavigate();
  const urlValue = new URLSearchParams(location.search).get(key);
  const removeUrlValue = useCallback(() => {
    const params = new URLSearchParams(location.search);
    params.delete(key);
    params.delete("page");
    navigate({ pathname: location.pathname, search: params.toString(), hash: location.hash }, { replace: true });
  }, [key, location, navigate]);
  useEffect(() => {
    if (!active || urlValue === null) return;
    set(key, urlValue === "all" ? "" : urlValue);
    removeUrlValue();
  }, [active, key, removeUrlValue, set, urlValue]);
  const change = useCallback((value: string) => {
    const next = value === "all" ? "" : value;
    if (active) {
      set(key, next);
      if (urlValue !== null) removeUrlValue();
    } else setLocal(next);
  }, [active, key, removeUrlValue, set, urlValue]);
  return [active ? (urlValue === "all" ? "" : urlValue) ?? scope[key] : local, change];
}
