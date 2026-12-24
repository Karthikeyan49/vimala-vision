import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { cleanup, configure } from "@testing-library/react";

// Pages load lazily: under a full parallel run the first screen of a file can take
// longer than Testing Library's 1 s default to appear (the old "transient shell
// test" finding). Wait up to 5 s — still far inside the 15 s test timeout.
configure({ asyncUtilTimeout: 5000 });

afterEach(() => {
  cleanup();
  // A test marked `@vitest-environment node` (the export encryption) has no browser storage.
  if (typeof localStorage !== "undefined") localStorage.clear();
  if (typeof sessionStorage !== "undefined") sessionStorage.clear();
});

/*
 * React Router's data router builds `new Request(url, { signal })` for every
 * navigation. Under jsdom that signal is jsdom's AbortSignal, which Node's own
 * Request (undici) refuses — a test-environment mismatch that cannot happen in
 * a browser. Construct without the foreign signal and expose it as-is.
 */
if (typeof globalThis.Request === "function") {
  const NodeRequest = globalThis.Request;
  class TestRequest extends NodeRequest {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      const { signal, ...rest } = init ?? {};
      super(input, rest);
      if (signal) Object.defineProperty(this, "signal", { value: signal });
    }
  }
  globalThis.Request = TestRequest as typeof Request;
}

// jsdom's selector engine (nwsapi 2.2.27) calls itself without end when asked for :modal, :fullscreen or :popover-open.
// Floating UI asks for them on every position update of a popover / dropdown (isTopLayer), so any test that opened a
// RecordCombobox, a Select or a Popover spun a CPU for seconds to minutes ("Timeout calling onTaskUpdate"). A page in
// jsdom is never fullscreen, modal by showModal() or a popover-attribute popover, so answer false at once.
if (typeof Element !== "undefined") {
  const nativeMatches = Element.prototype.matches;
  const never = /^:(modal|fullscreen|popover-open|picture-in-picture)$/;
  Element.prototype.matches = function matches(this: Element, selector: string) {
    return never.test(selector) ? false : nativeMatches.call(this, selector);
  };
}

// jsdom has neither; Radix primitives and ScrollableX call both on mount.
if (!("ResizeObserver" in globalThis)) {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as unknown as { ResizeObserver: typeof ResizeObserverStub }).ResizeObserver = ResizeObserverStub;
}

// Every browser has it; jsdom does not (WorkspaceTabs keeps the open tab in view with it).
if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = function scrollIntoView() {};
}

if (typeof window !== "undefined" && !window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList;
}
