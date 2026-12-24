import { useRef, useEffect, useState, useCallback } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

interface ScrollableXProps {
  children: React.ReactNode;
  className?: string;
}

/**
 * Wraps any horizontally-scrollable container and renders a floating mirror
 * scrollbar via a portal, fixed at the bottom of the viewport. The bar is
 * only shown when the element is actually wider than its container and is
 * currently visible on screen.
 */
export function ScrollableX({ children, className }: ScrollableXProps) {
  const contentRef = useRef<HTMLDivElement>(null);
  const mirrorRef  = useRef<HTMLDivElement>(null);
  const syncing    = useRef(false);

  const [bar, setBar] = useState<{
    visible: boolean;
    left: number;
    width: number;
    scrollWidth: number;
  }>({ visible: false, left: 0, width: 0, scrollWidth: 0 });

  const refresh = useCallback(() => {
    const el = contentRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vh   = window.innerHeight;
    const hasH = el.scrollWidth > el.clientWidth + 2;
    /*
     * Hidden while a modal is open.
     *
     * This bar is portaled to <body> at z-index 9999, well above the dialog
     * overlay's z-50, so it went on floating across the bottom of the screen in
     * front of the dimmed backdrop — a live control for a table the dialog was
     * covering. Worse, it is the one thing on screen that still looked
     * interactive while everything behind it was inert.
     *
     * Radix stamps `data-scroll-locked` on <body> for exactly the duration of a
     * modal, which is a more honest signal than counting open dialogs: it is
     * set by the same scroll-lock that makes the page behind unusable.
     */
    const modalOpen = document.body.hasAttribute("data-scroll-locked");
    setBar({
      visible:     hasH && !modalOpen && rect.top < vh - 10 && rect.bottom > 10,
      left:        rect.left,
      width:       rect.width,
      scrollWidth: el.scrollWidth,
    });
  }, []);

  // Sync content → mirror
  const onContentScroll = useCallback(() => {
    if (!syncing.current && mirrorRef.current && contentRef.current) {
      syncing.current = true;
      mirrorRef.current.scrollLeft = contentRef.current.scrollLeft;
      syncing.current = false;
    }
    refresh();
  }, [refresh]);

  // Sync mirror → content
  const onMirrorScroll = useCallback(() => {
    if (!syncing.current && mirrorRef.current && contentRef.current) {
      syncing.current = true;
      contentRef.current.scrollLeft = mirrorRef.current.scrollLeft;
      syncing.current = false;
    }
  }, []);

  useEffect(() => {
    const el   = contentRef.current;
    const main = document.querySelector("main");
    if (!el) return;

    el.addEventListener("scroll", onContentScroll, { passive: true });
    main?.addEventListener("scroll", refresh, { passive: true });
    window.addEventListener("resize", refresh);

    const ro = new ResizeObserver(refresh);
    ro.observe(el);

    // Nothing scrolls or resizes when a dialog opens, so without watching the
    // attribute itself the bar would keep whatever visibility it had at the
    // moment the modal appeared.
    const bodyObserver = new MutationObserver(refresh);
    bodyObserver.observe(document.body, { attributes: true, attributeFilter: ["data-scroll-locked"] });

    refresh();

    return () => {
      el.removeEventListener("scroll", onContentScroll);
      main?.removeEventListener("scroll", refresh);
      window.removeEventListener("resize", refresh);
      ro.disconnect();
      bodyObserver.disconnect();
    };
  }, [onContentScroll, refresh]);

  return (
    <>
      {/* eco-noscrollbar: the floating mirror below is the horizontal control.
          Leaving the native bar on as well put two near-identical scrollbars
          for the same axis one above the other. */}
      <div ref={contentRef} className={cn("overflow-x-auto eco-noscrollbar", className)}>
        {children}
      </div>

      {bar.visible && createPortal(
        <div
          /* Tokens, not literals: a hardcoded white rail was invisible against
             the dark theme's background, and the bar it framed disappeared with
             it. Only geometry stays inline, since it is measured at runtime. */
          className="rounded-lg border border-border bg-card/95 shadow-sm backdrop-blur-sm"
          style={{
            position: "fixed",
            bottom:   6,
            left:     bar.left,
            width:    bar.width,
            height:   16,
            zIndex:   9999,
            padding:  "2px 0",
          }}
        >
          <div
            ref={mirrorRef}
            onScroll={onMirrorScroll}
            className="eco-float-scroll"
            style={{
              overflowX:      "auto",
              overflowY:      "hidden",
              height:         "100%",
              borderRadius:   8,
              scrollbarWidth: "thin",
            } as React.CSSProperties}
          >
            <div style={{ width: bar.scrollWidth, height: 1 }} />
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
