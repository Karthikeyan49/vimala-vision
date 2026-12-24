import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import { applySkin } from "./lib/uiSkin";
import { applyTheme } from "./lib/theme";
// Catch the browser's install offer before any screen mounts ("RV Clothing" in the Start menu).
import "./hooks/useInstallApp";

// A page's stylesheet that did not arrive (a connection dropped while someone clicks quickly from
// page to page) is fetched again instead of failing the whole page with "Something went wrong".
// A script that cannot load still reaches the ErrorBoundary ("A new version is available").
window.addEventListener("vite:preloadError", (event) => {
  const message = String((event as Event & { payload?: Error }).payload?.message ?? "");
  const url = /^Unable to preload CSS for (\S+)/.exec(message)?.[1];
  if (!url) return;
  event.preventDefault();
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = url;
  document.head.appendChild(link);
});

// The offline app shell (public/sw.js): a shop or stall POS still opens without a connection.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    // A browser set up as a counter fetches the billing page's own files on every start, whatever page is open: after an
    // update they are then on this computer before the internet drops, not only once somebody opens the counter.
    void navigator.serviceWorker.ready.then(() => {
      if (localStorage.getItem("rv_pos_device")) return import("./pages/sales/pos/Pos");
    }).catch(() => undefined);
  });
}

// The enterprise look for the ERP screens (not the phone apps), set before the first paint.
applySkin(window.location.pathname);
applyTheme();

ReactDOM.createRoot(document.getElementById("root")!).render(<App />);
