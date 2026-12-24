import { useEffect, useRef } from "react";
import { BRAND } from "@/brand";
import { setTabTitle } from "@/lib/workspaceTabs";

/** Keep both the workspace tab title and the browser document title in sync with the active tab. */
export function useSalesPageTitle(pathname: string, label: string): void {
  const previousTitle = useRef<string | null>(null);

  useEffect(() => {
    setTabTitle(pathname, label);
    if (previousTitle.current === null) previousTitle.current = document.title;
    document.title = `${label} — ${BRAND.product}`;
  }, [pathname, label]);

  useEffect(() => () => {
    if (previousTitle.current !== null) document.title = previousTitle.current;
  }, []);
}
