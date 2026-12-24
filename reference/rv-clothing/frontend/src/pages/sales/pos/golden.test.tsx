import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { posStore, toSync } from "@/lib/pos/store";
import { amount, billDiscount, cell, complete, lineDiscount, openPay, payMode, put, renderCounter, scan, setNetwork } from "./posTestUtils";

/*
 * The golden bills: fixed carts made on the counter screen, and the exact JSON each sends to POST /pos/sync.
 * lib/pos/golden/to-sync.json was written by the counter as it was on 24 Dec 2026, before its logic moved to lib/pos.
 * It must never change by one character. A new optional field is sent only when it is filled.
 */
const apiGet = vi.fn();
const apiPost = vi.fn();
vi.mock("@/lib/api/admin", () => ({ api: { get: (...a: unknown[]) => apiGet(...a), post: (...a: unknown[]) => apiPost(...a) } }));
vi.mock("@/lib/confirm", () => ({ confirmAction: vi.fn(async () => true) }));
vi.mock("@/lib/pos/receipt", async (real) => ({ ...await real<object>(), printReceipt: vi.fn(async () => true) }));
vi.mock("./ShiftBar", () => ({ ShiftBar: () => null }));

const file = resolve(__dirname, "../../../lib/pos/golden/to-sync.json");

const CARTS: Record<string, () => void | Promise<void>> = {
  "single item": () => scan("8900000000101"),
  "quantity break over two sizes": () => { scan("4*8900000000101"); scan("3*8900000000102"); openPay(); amount("Cash received", "3100"); },
  "set": () => scan("2*8900000000041"),
  "set with another size": async () => {
    scan("8900000000041");
    fireEvent.change(await screen.findByLabelText(/Size of School shirt/), { target: { value: "102" } });
  },
  "offer": () => scan("4*8900000000107"),
  "garment above the GST limit": () => scan("8900000000104"),
  "garment brought under the GST limit by a line discount": async () => { scan("8900000000104"); await lineDiscount(1, "100", "Small mark"); },
  "garment brought under the GST limit by a bill discount": () => { scan("8900000000104"); scan("8900000000101"); billDiscount("200", "Two children"); },
  "price without GST": () => scan("3*8900000000105"),
  "line discount in percent": async () => { scan("3*8900000000101"); await lineDiscount(1, "75", "Sibling", true); },
  "bill discount with a locked item": () => { scan("8900000000101"); scan("2*8900000000105"); scan("8900000000108"); billDiscount("55.55", "Round figure"); },
  "cloth in metres from a roll": async () => {
    scan("ROLL0061");
    const dialog = within(await screen.findByRole("dialog", { name: "Cut Grey suiting" }));
    fireEvent.change(dialog.getByLabelText("Metres"), { target: { value: "2.75" } });
    fireEvent.click(dialog.getByRole("radio", { name: "Pant" }));
    fireEvent.click(dialog.getByRole("button", { name: /^Add/ }));
    await screen.findByRole("row", { name: /Grey suiting/ });
  },
  "cloth by quantity prefix": () => scan("1.3*8900000000106"),
  "split payment": () => { scan("8900000000103"); openPay(); payMode("Split payment"); amount("Cash amount", "217.35"); amount(/UPI reference/, "UPI-778899"); },
  "mixed payment with card": () => {
    scan("2*8900000000103"); openPay(); payMode("Split payment"); payMode("Cash + UPI + Card"); amount("Cash amount", "500"); amount("UPI amount", "334.7");
    amount(/Card slip/, "4242"); amount(/UPI reference/, "UPI-1");
  },
  "card": () => { scan("8900000000103"); openPay(); payMode("Card"); amount(/Card slip/, "APPR77"); },
  "walk-in name, mobile and salesperson": () => {
    scan("8900000000107");
    put(screen.getByLabelText("Sales person"), "Ash");
    put(screen.getByLabelText("Customer name"), "Meena");
    put(screen.getByLabelText("Customer mobile"), "9842012345");
  },
  "loyalty card with a line discount": async () => {
    scan("2*8900000000101"); fireEvent.change(screen.getByLabelText("Loyalty card no."), { target: { value: "LC-0099" } }); await lineDiscount(1, "20", "Regular customer");
  },
  "changed price": async () => {
    scan("8900000000103"); put(cell(1, "Rate"), "600");
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getAllByRole("textbox")[0]).toHaveValue("600");
    fireEvent.change(dialog.getAllByRole("textbox")[1], { target: { value: "Old stock" } });
    fireEvent.click(dialog.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  },
  "a full counter bill": async () => {
    scan("5*8900000000101"); scan("2*8900000000102"); scan("8900000000041"); scan("3*8900000000107"); scan("8900000000108"); scan("0.85*8900000000106"); scan("8900000000105");
    await lineDiscount(1, "3", "Sibling", true); billDiscount("111.11", "School order"); openPay(); amount("Cash received", "5000");
  },
  "offline": () => { setNetwork(false); scan("2*8900000000101"); scan("8900000000105"); },
};

describe("golden bills", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 24, 11, 22, 33) });
    let n = 0;
    vi.spyOn(posStore, "newLocalId").mockImplementation(() => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
    apiGet.mockReset().mockResolvedValue({ data: [] });
    apiPost.mockReset().mockImplementation(async (_p: string, body: { bills: { local_id: string; bill_no: string }[] }) => ({ data: { results: [{ local_id: body.bills[0].local_id, status: "accepted", bill_id: 9, bill_no: body.bills[0].bill_no }] } }));
    setNetwork(true);
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); setNetwork(true); });

  for (const [name, make] of Object.entries(CARTS)) {
    it(name, async () => {
      await act(async () => { renderCounter(); });
      await make();
      complete();
      await waitFor(() => expect(posStore.recent(1)).toHaveLength(1));
      const sent = name === "offline" ? toSync(posStore.queue(1)[0].bill) : apiPost.mock.calls.find((c) => c[0] === "/pos/sync")![1].bills[0];
      const actual = JSON.stringify(sent);
      expect(actual).toBe(JSON.stringify(JSON.parse(readFileSync(file, "utf8"))[name]));
    });
  }
});
