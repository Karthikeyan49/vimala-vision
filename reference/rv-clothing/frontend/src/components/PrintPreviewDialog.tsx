import { Suspense, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Route, Routes } from "react-router-dom";
import { Loader2, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NoAccess } from "@/components/NoAccess";
import { PrintEmbedContext } from "@/components/PrintLayout";
import { useAuth } from "@/contexts/AuthContext";
import { printRoutes } from "@/routes";
import { setPrintPreviewHost, type PrintDoc } from "@/lib/printPreview";

/**
 * The print pop-up. The print page is rendered by this app straight into a blank
 * frame (a portal), not loaded from the server: the site forbids being framed
 * (X-Frame-Options DENY, frame-ancestors 'none'), and a blank frame has no
 * response to carry those headers. The frame gives the page its own paper-sized
 * document to print. Mount once.
 */
export function PrintPreviewHost() {
  const [doc, setDoc] = useState<PrintDoc | null>(null);
  const [body, setBody] = useState<HTMLElement | null>(null);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const { can } = useAuth();
  useEffect(() => {
    setPrintPreviewHost((d) => { setBody(null); setDoc(d); });
    return () => setPrintPreviewHost(null);
  }, []);

  // Give the frame the app's styles (and any a lazy page adds later), then render into its body.
  const attach = (el: HTMLIFrameElement | null) => {
    frame.current = el;
    const fdoc = el?.contentDocument;
    if (!el || !fdoc || body) return;
    const copy = (n: Node) => {
      if (n instanceof HTMLStyleElement || (n instanceof HTMLLinkElement && n.rel === "stylesheet")) fdoc.head.appendChild(n.cloneNode(true));
    };
    document.head.childNodes.forEach(copy);
    const watch = new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach(copy)));
    watch.observe(document.head, { childList: true });
    el.addEventListener("load", () => watch.disconnect(), { once: true });
    fdoc.documentElement.className = document.documentElement.className;
    fdoc.documentElement.classList.remove("dark"); // paper is white
    fdoc.body.style.margin = "0";
    setBody(fdoc.body);
  };

  const route = doc ? printRoutes.find((r) => matches(r.path, doc.path)) : undefined;

  return (
    <Dialog open={!!doc} onOpenChange={(v) => { if (!v) { setDoc(null); setBody(null); } }}>
      <DialogContent className="flex h-[92vh] max-w-5xl flex-col gap-3 p-4">
        <DialogHeader className="flex-row items-center justify-between gap-3 space-y-0 pr-8">
          <div>
            <DialogTitle>{doc?.title}</DialogTitle>
            <DialogDescription>Check it, then print.</DialogDescription>
          </div>
          <Button onClick={() => frame.current?.contentWindow?.print()} disabled={!body}>
            {body ? <Printer className="h-4 w-4" /> : <Loader2 className="h-4 w-4 animate-spin" />} Print
          </Button>
        </DialogHeader>
        {doc && (
          <iframe ref={attach} title={doc.title} className="min-h-0 w-full flex-1 rounded-lg border bg-muted/40" />
        )}
        {doc && body && createPortal(
          <PrintEmbedContext.Provider value>
            <Suspense fallback={<div className="p-6 text-sm text-muted-foreground">Loading…</div>}>
              {route && !can(route.permission) ? <NoAccess fullScreen /> : (
                <Routes location={doc.path}>
                  {printRoutes.map((r) => <Route key={r.path} path={r.path} element={<r.element />} />)}
                </Routes>
              )}
            </Suspense>
          </PrintEmbedContext.Provider>,
          body,
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Does a route pattern ("/print/bills/:id") match a path ("/print/bills/7")? */
function matches(pattern: string, path: string): boolean {
  const a = pattern.split("/");
  const b = path.split("?")[0].split("/");
  return a.length === b.length && a.every((seg, i) => seg.startsWith(":") || seg === b[i]);
}
