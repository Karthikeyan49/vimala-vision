import { useSyncExternalStore } from "react";

/**
 * Light or dark, chosen per device and remembered in this browser. Light until someone chooses.
 *
 * `html.dark` carries it: index.css swaps the tokens and tailwind.config.ts the amber / red / green
 * boxes, so a screen needs no dark classes of its own. Paper stays white: the /print pages and
 * the print pop-up never get the class, and the dark tokens are for screens only.
 * public/theme.js sets the same class before the first paint; keep the two alike.
 */
export type Theme = "light" | "dark";
const KEY = "rv.theme";
const listeners = new Set<() => void>();

export function getTheme(): Theme {
  try { return localStorage.getItem(KEY) === "dark" ? "dark" : "light"; } catch { return "light"; }
}

export function applyTheme(pathname: string = window.location.pathname): void {
  document.documentElement.classList.toggle("dark", getTheme() === "dark" && !pathname.startsWith("/print/"));
}

export function setTheme(theme: Theme): void {
  try { localStorage.setItem(KEY, theme); } catch { /* private window: this page only */ }
  applyTheme();
  listeners.forEach((f) => f());
}

// Another tab of the same browser changed it.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => { if (e.key === KEY) { applyTheme(); listeners.forEach((f) => f()); } });
}

const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };

export function useTheme() {
  const theme = useSyncExternalStore(subscribe, getTheme, getTheme);
  return { theme, toggle: () => setTheme(theme === "dark" ? "light" : "dark") };
}
