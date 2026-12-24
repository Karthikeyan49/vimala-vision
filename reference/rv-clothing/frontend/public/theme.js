// Dark mode before the first paint, so the page does not flash white. Same rule as src/lib/theme.ts.
try {
  if (localStorage.getItem("rv.theme") === "dark" && !location.pathname.startsWith("/print/")) document.documentElement.classList.add("dark");
} catch (e) { /* storage blocked: light */ }
