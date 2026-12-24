import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

type Handler = (event: Record<string, unknown>) => void;

/** The service worker with a pretend browser around it. */
function start(fetchPage: () => Promise<Response>) {
  const on: Record<string, Handler> = {};
  const saved = new Map<string, string>();
  const caches = {
    open: async () => ({ addAll: async () => undefined, put: async (k: string | Request, r: Response) => { saved.set(typeof k === "string" ? k : new URL(k.url).pathname, await r.text()); } }),
    keys: async () => [], delete: async () => true,
    match: async (k: string) => (saved.has(k) ? new Response(saved.get(k)) : undefined),
  };
  const self = { addEventListener: (n: string, h: Handler) => { on[n] = h; }, location: { origin: "https://shop.test" }, clients: { claim: vi.fn() }, skipWaiting: vi.fn() };
  new Function("self", "caches", "fetch", readFileSync("public/sw.js", "utf8"))(self, caches, fetchPage);
  const open = async (path: string) => {
    const waits: Promise<unknown>[] = [];
    let answer!: Promise<Response>;
    on.fetch({ request: { method: "GET", mode: "navigate", url: `https://shop.test${path}` }, respondWith: (p: Promise<Response>) => { answer = p; }, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    const text = await (await answer).text();   // the browser reads the page at once
    await Promise.all(waits);
    return text;
  };
  return { open, saved };
}

describe("offline page (public/sw.js)", () => {
  it("keeps the newest page for the next time the internet is off", async () => {
    let page: () => Promise<Response> = async () => new Response("version 1");
    const sw = start(() => page());
    expect(await sw.open("/sales/pos")).toBe("version 1");
    page = async () => new Response("version 2");
    await sw.open("/");
    page = () => Promise.reject(new Error("offline"));
    expect(await sw.open("/sales/pos")).toBe("version 2");
  });

  it("does not keep an error page", async () => {
    let page: () => Promise<Response> = async () => new Response("good");
    const sw = start(() => page());
    await sw.open("/");
    page = async () => new Response("server error", { status: 500 });
    await sw.open("/");
    page = () => Promise.reject(new Error("offline"));
    expect(await sw.open("/")).toBe("good");
  });
});
