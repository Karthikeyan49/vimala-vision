import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { AuthContext, defaultAuthValue } from "@/contexts/AuthContext";
import fixture from "@/lib/pos/golden/fixture.json";
import { posStore, type PosCatalog, type PosDevice } from "@/lib/pos/store";
import { hasPermission, type PermissionKey } from "@/lib/permissions";
import { BillScreen } from "./billing/BillScreen";

/** The counter and item list the golden bills are made with (the API test makes the same items on the server). */
export const goldenDevice = fixture.device as PosDevice;
export const goldenCatalog = {
  device: goldenDevice, channel: "retail", items: fixture.items, bundles: fixture.bundles, promotions: fixture.promotions, rolls: fixture.rolls, salespeople: fixture.salespeople,
  schools: [{ id: 1, name: "Green Park", group_id: null }], piece_barcodes: [],
  policy: { allow_split_tender: true, offline_policy: "allow_review", can_discount: true, can_override_price: true, can_void: true, can_return: true, can_collect_advance: true, require_open_shift: false, max_discount_pct: 10 },
  business: { name: "RV Clothing", address: "Karur", phone: null, gstin: "33AABCR1234A1Z9", footer: null },
  generated_at: "2026-12-24T10:00:00Z",
} as unknown as PosCatalog;

export function asUser(children: React.ReactNode, permissions: PermissionKey[] = ["pos.use", "pos.discount", "pos.price_override", "pos.return", "advances.collect"], url = "/sales/pos") {
  return (
    <MemoryRouter initialEntries={[url]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthContext.Provider value={{
        ...defaultAuthValue, permissions,
        user: { user_id: 1, name: "QA Cashier", email: "qa.cashier@test.local", phone: null, role: "cashier", role_label: "Cashier", all_locations: false, locations: [], pos_allowed: true, approver_level: 0, permissions },
        can: (p) => (Array.isArray(p) ? p.some((k) => hasPermission(permissions, k)) : hasPermission(permissions, p)),
      }}>{children}</AuthContext.Provider>
    </MemoryRouter>
  );
}

/** The counter screen as the page holds it: a sold bill lowers the item list it was given. */
type Props = Partial<Parameters<typeof BillScreen>[0]>;
export function Counter({ catalog = goldenCatalog, device = goldenDevice, online = true, onQueued = () => {}, ...rest }: Props) {
  const [cat, setCat] = useState(catalog);
  return <BillScreen device={device} catalog={cat} cashier="QA Cashier" online={online} onCatalog={setCat} onQueued={onQueued} {...rest} />;
}
export const renderCounter = (props: Props = {}, permissions?: PermissionKey[]) => {
  posStore.setDevice(props.device ?? goldenDevice);
  posStore.setCatalog((props.device ?? goldenDevice).id, props.catalog ?? goldenCatalog);
  return render(asUser(<Counter {...props} />, permissions));
};

export function setNetwork(up: boolean) {
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => up });
}

/** The box on the empty line under the items; the one search box when the bill is shown as cards. */
export const entry = () => document.querySelector<HTMLInputElement>('[data-bill-next] input[aria-label^="Item name"], #bill-entry')!;
export const type = (text: string) => fireEvent.change(entry(), { target: { value: text } });
/** Type (or scan) a code and press Enter; "3*CODE" gives the quantity. */
export function scan(code: string) {
  type(code);
  fireEvent.keyDown(entry(), { key: "Enter" });
}
export const press = (key: string, opts: { alt?: boolean; ctrl?: boolean } = {}) => fireEvent.keyDown(document.body, { key, altKey: opts.alt, ctrlKey: opts.ctrl });
/** A box of the sheet: cell(1, "Quantity"). */
export const cell = (line: number, label: string) => screen.getByLabelText(`${label}, line ${line}`) as HTMLInputElement;
export function put(box: HTMLElement, value: string, key = "Enter") {
  box.focus();
  fireEvent.change(box, { target: { value } });
  fireEvent.keyDown(box, { key });
}
export const lines = () => [...document.querySelectorAll<HTMLElement>("[data-bill-line]")].map((x) => x.getAttribute("aria-label"));
/** The big figure on top: the bill amount. */
export const total = () => document.querySelector("[data-bill-total]")!.textContent!;
export const payable = () => document.querySelector("[data-payable]")!.textContent!;

export const payBox = () => within(screen.getByRole("dialog", { name: "Payment" }));
export const openPay = () => { press("F10"); return payBox(); };
export const payMode = (name: string | RegExp) => fireEvent.click(payBox().getByRole("radio", { name }));
export const amount = (label: string | RegExp, value: string) => fireEvent.change(payBox().getByLabelText(label), { target: { value } });
/** F10, then Save and print (or, when the payment is open already, only the button). */
export function complete(button = "Save and print") {
  if (!screen.queryByRole("dialog", { name: "Payment" })) press("F10");
  fireEvent.click(payBox().getByRole("button", { name: button }));
}
/** The bill is saved: close its box, as Enter does, and stand before an empty bill. */
export async function nextBill() {
  fireEvent.click(await screen.findByRole("button", { name: "Next bill" }));
  await waitFor(() => expect(lines()).toEqual([]));
}

export async function lineDiscount(line: number, value: string, reason: string, pct = false) {
  put(cell(line, pct ? "Discount per cent" : "Discount amount"), value);
  const dialog = within(await screen.findByRole("dialog", { name: "Line discount" }));
  fireEvent.change(dialog.getByPlaceholderText(/Sibling discount/), { target: { value: reason } });
  fireEvent.click(dialog.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
}
export function billDiscount(value: string, reason: string, pct = false) {
  put(screen.getByLabelText(pct ? "Discount per cent" : "Discount amount"), value, "Tab");
  fireEvent.blur(screen.getByLabelText(pct ? "Discount per cent" : "Discount amount"));
  fireEvent.change(screen.getByLabelText("Reason for the discount"), { target: { value: reason } });
}
