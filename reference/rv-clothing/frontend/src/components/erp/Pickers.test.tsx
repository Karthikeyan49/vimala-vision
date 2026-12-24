import { act, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api/admin";
import { ItemPicker, VariantPicker, PartyPicker, pickerPage, useAsyncOptions, type PickerPage } from "./Pickers";

const { combo } = vi.hoisted(() => ({ combo: vi.fn() }));
vi.mock("@/components/RecordCombobox", () => ({ RecordCombobox: (props: unknown) => { combo(props); return null; } }));
vi.mock("./QuickCreate", () => ({ useQuickCreate: () => false, QUICK: {}, QuickCreateDialog: () => null }));
vi.mock("@/lib/api/admin", () => ({ api: { get: vi.fn() } }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(200); });
const ids = (n: number, start = 1) => Array.from({ length: n }, (_, i) => i + start);
const lastCombo = () => combo.mock.calls.at(-1)![0];

beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); });
afterEach(() => { vi.useRealTimers(); });

describe("useAsyncOptions", () => {
  it("loads the empty term, appends once per page and stops at the total", async () => {
    const all = ids(65);
    const load = vi.fn(async (_term: string, page: number) => ({ rows: all.slice((page - 1) * 30, page * 30), total: all.length }));
    const { result } = renderHook(() => useAsyncOptions(load, []));
    expect(load).not.toHaveBeenCalled();
    await tick();
    expect(load).toHaveBeenCalledWith("", 1);
    expect(result.current.rows).toEqual(ids(30));
    expect(result.current.total).toBe(65);
    expect(result.current.hasMore).toBe(true);
    await act(async () => { result.current.loadMore(); result.current.loadMore(); });
    expect(load).toHaveBeenCalledTimes(2);
    expect(result.current.rows).toEqual(ids(60));
    await act(async () => result.current.loadMore());
    expect(result.current.rows).toEqual(all);
    expect(result.current.hasMore).toBe(false);
    await act(async () => result.current.loadMore());
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("resets rows, total and page immediately on a new term", async () => {
    const load = vi.fn(async (term: string, page: number) => ({ rows: [term + page], total: term ? 1 : 2 }));
    const { result } = renderHook(() => useAsyncOptions(load, []));
    await tick();
    await act(async () => result.current.loadMore());
    act(() => result.current.search("shirt"));
    expect(result.current.rows).toEqual([]);
    expect(result.current.total).toBe(0);
    expect(result.current.loading).toBe(true);
    await tick();
    expect(load).toHaveBeenLastCalledWith("shirt", 1);
    expect(result.current.rows).toEqual(["shirt1"]);
    expect(result.current.hasMore).toBe(false);
  });

  it("ignores an old first page even before the new debounce fires", async () => {
    const old = deferred<PickerPage<string>>();
    const load = vi.fn((term: string) => term ? Promise.resolve({ rows: [term], total: 1 }) : old.promise);
    const { result } = renderHook(() => useAsyncOptions(load, []));
    await tick();
    act(() => result.current.search("new"));
    await act(async () => old.resolve({ rows: ["stale"], total: 100 }));
    expect(result.current.rows).toEqual([]);
    expect(result.current.loading).toBe(true);
    await tick();
    expect(result.current.rows).toEqual(["new"]);
    expect(result.current.total).toBe(1);
  });

  it("ignores a stale appended page and its loading cleanup", async () => {
    const oldPage = deferred<PickerPage<string>>();
    const newPage = deferred<PickerPage<string>>();
    const load = vi.fn((term: string, page: number) => term ? newPage.promise : page === 1 ? Promise.resolve({ rows: ["old1"], total: 2 }) : oldPage.promise);
    const { result } = renderHook(() => useAsyncOptions(load, []));
    await tick();
    act(() => result.current.loadMore());
    act(() => result.current.search("new"));
    await tick();
    await act(async () => oldPage.resolve({ rows: ["old2"], total: 2 }));
    expect(result.current.rows).toEqual([]);
    expect(result.current.loading).toBe(true);
    act(() => result.current.loadMore());
    expect(load).toHaveBeenCalledTimes(3);
    await act(async () => newPage.resolve({ rows: ["new1"], total: 1 }));
    expect(result.current.rows).toEqual(["new1"]);
  });

  it("restarts with the new filter and invalidates the old answer", async () => {
    const old = deferred<PickerPage<string>>();
    const load = vi.fn((filter: string) => filter === "garment" ? old.promise : Promise.resolve({ rows: [filter], total: 1 }));
    const { result, rerender } = renderHook(({ type }) => useAsyncOptions(() => load(type), [type]), { initialProps: { type: "garment" } });
    await tick();
    rerender({ type: "fabric" });
    await act(async () => old.resolve({ rows: ["shirt"], total: 48 }));
    await tick();
    expect(result.current.rows).toEqual(["fabric"]);
    expect(result.current.total).toBe(1);
  });

  it("keeps the loaded rows and permits retry after a later page fails", async () => {
    const load = vi.fn().mockResolvedValueOnce({ rows: [1], total: 2 }).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ rows: [2], total: 2 });
    const { result } = renderHook(() => useAsyncOptions<number>(load, []));
    await tick();
    await act(async () => result.current.loadMore());
    expect(result.current.rows).toEqual([1]);
    expect(result.current.hasMore).toBe(true);
    expect(result.current.loading).toBe(false);
    await act(async () => result.current.loadMore());
    expect(load).toHaveBeenLastCalledWith("", 2);
    expect(result.current.rows).toEqual([1, 2]);
  });

  it("cancels a pending initial search on unmount", async () => {
    const load = vi.fn();
    const { unmount } = renderHook(() => useAsyncOptions(load, []));
    unmount();
    await tick();
    expect(load).not.toHaveBeenCalled();
  });
});

describe("picker loaders and PO category narrowing", () => {
  it("adapts 50-row list pages into contiguous 30-option batches", async () => {
    const all = ids(105);
    vi.mocked(api.get).mockImplementation(async (_path, params) => ({ success: true, data: all.slice((Number(params?.page) - 1) * 50, Number(params?.page) * 50), pagination: { total: all.length } }) as never);
    const batches = [];
    for (const page of [1, 2, 3, 4]) batches.push(await pickerPage<number>("/items", { type: "garment" }, page));
    expect(batches.map((b) => b.rows.length)).toEqual([30, 30, 30, 15]);
    expect(batches.flatMap((b) => b.rows)).toEqual(all);
    expect(api.get).toHaveBeenCalledWith("/items", expect.objectContaining({ type: "garment", per_page: 50, page: 3 }));
  });

  it("keeps the PO garment model filter on every page and returns the complete chosen row", async () => {
    const all = ids(63).map((id) => ({ id, name: `Shirt ${id}`, sku: `S${id}`, item_type: "garment", sizes: "S, M", school_name: null, uom: "pc" }));
    vi.mocked(api.get).mockImplementation(async (_path, params) => ({ success: true, data: all.slice((Number(params?.page) - 1) * 50, Number(params?.page) * 50), pagination: { total: all.length } }) as never);
    const onChange = vi.fn();
    render(<ItemPicker value={null} onChange={onChange} types={["garment"]} create={false} />);
    await tick();
    await act(async () => lastCombo().onLoadMore());
    await act(async () => lastCombo().onLoadMore());
    expect(lastCombo().options).toHaveLength(63);
    expect(lastCombo().hasMore).toBe(false);
    for (const [path, params] of vi.mocked(api.get).mock.calls) {
      expect(path).toBe("/items");
      expect(params).toMatchObject({ type: "garment", status: "active", sort: "name", dir: "asc" });
    }
    act(() => lastCombo().onChange("63"));
    expect(onChange).toHaveBeenLastCalledWith(all[62]);
  });

  it("handles a short first type and a long second type without gaps or duplicates", async () => {
    const byType = { fabric: ids(4).map((id) => ({ id, name: `Fabric ${id}`, sku: `F${id}` })), garment: ids(63, 100).map((id) => ({ id, name: `Shirt ${id}`, sku: `S${id}` })) };
    vi.mocked(api.get).mockImplementation(async (_path, params) => {
      const all = byType[params!.type as keyof typeof byType];
      return { success: true, data: all.slice((Number(params?.page) - 1) * 50, Number(params?.page) * 50), pagination: { total: all.length } } as never;
    });
    render(<ItemPicker value={null} onChange={vi.fn()} types={["fabric", "garment", "fabric"]} create={false} />);
    await tick();
    expect(lastCombo().options).toHaveLength(30);
    expect(lastCombo().total).toBe(67);
    await act(async () => lastCombo().onLoadMore());
    await act(async () => lastCombo().onLoadMore());
    expect(lastCombo().options.map((o: { value: string }) => Number(o.value))).toEqual([...ids(4), ...ids(63, 100)]);
    expect(lastCombo().hasMore).toBe(false);
  });

  it("keeps variant type, school, stock and pricing filters across pages", async () => {
    vi.mocked(api.get).mockImplementation(async (_path, params) => ({ success: true, data: [{ id: Number(params?.page), label: "Shirt", variant_sku: "S", uom: "pc" }], pagination: { total: 2 } }) as never);
    render(<VariantPicker value={null} onChange={vi.fn()} types={["garment"]} schoolId={7} partyId={9} locationId={2} channel="retail" create={false} />);
    await tick();
    await act(async () => lastCombo().onLoadMore());
    expect(api.get).toHaveBeenLastCalledWith("/variants/search", { q: "", type: "garment", school_id: 7, party_id: 9, location_id: 2, channel: "retail", page: 2, limit: 30 });
  });

  it("keeps the vendor role on subsequent party pages", async () => {
    vi.mocked(api.get).mockImplementation(async (_path, params) => ({ success: true, data: [{ id: Number(params?.page), name: "Vendor", code: "V" }], pagination: { total: 2 } }) as never);
    render(<PartyPicker value={null} onChange={vi.fn()} role="supplier" create={false} />);
    await tick();
    await act(async () => lastCombo().onLoadMore());
    expect(api.get).toHaveBeenLastCalledWith("/parties/search", { q: "", role: "supplier", page: 2, limit: 30 });
  });
});
