import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { FormDialog } from "@/components/erp/FormDialog";
import { FormPage } from "@/components/erp/FormPage";
import { PageHead } from "@/components/erp/PageHead";
import { NumberStepper } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { installKeyboard } from "./engine";

/** jsdom draws nothing, so every element counts as on screen here. */
let uninstall: () => void;
const help = vi.fn();
const search = vi.fn();
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  help.mockReset(); search.mockReset();
  uninstall = installKeyboard({ help, search });
});
afterEach(() => { uninstall(); vi.restoreAllMocks(); });
const enter = (el: HTMLElement, more = {}) => fireEvent.keyDown(el, { key: "Enter", ...more });

describe("Enter in a record form", () => {
  const scan = vi.fn();
  const save = vi.fn(async () => ({ keepOpen: true }));
  const form = () => render(<MemoryRouter><main><FormDialog open onOpenChange={() => {}} title="Pack" onSubmit={save}>
    <Input aria-label="Name" />
    <Input aria-label="Scan" data-own-enter="" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); scan(); } }} />
    <NumberStepper aria-label="Qty" value="1" onChange={() => {}} onEnter={scan} />
    <textarea aria-label="Note" />
  </FormDialog></main></MemoryRouter>);
  beforeEach(() => { scan.mockReset(); save.mockClear(); });

  it("goes to the next box and never saves by itself", () => {
    form();
    screen.getByLabelText("Name").focus();
    enter(screen.getByLabelText("Name"));
    expect(screen.getByLabelText("Scan")).toHaveFocus();
    screen.getByLabelText("Qty").focus();
    enter(screen.getByLabelText("Name"), { shiftKey: true }); // first box: stays
    expect(screen.getByLabelText("Name")).toHaveFocus();
    expect(save).not.toHaveBeenCalled();
  });
  it("goes back to the box before with Shift", () => {
    render(<MemoryRouter><main><FormDialog open onOpenChange={() => {}} title="Two" onSubmit={save}><Input aria-label="A" /><Input aria-label="B" /></FormDialog></main></MemoryRouter>);
    enter(screen.getByLabelText("B"), { shiftKey: true });
    expect(screen.getByLabelText("A")).toHaveFocus();
    enter(screen.getByLabelText("A"));
    enter(screen.getByLabelText("B"));
    expect(screen.getByRole("button", { name: "Save" })).toHaveFocus();
    expect(save).not.toHaveBeenCalled();
  });
  it("is left to a scan box and to a box with its own Enter", () => {
    form();
    screen.getByLabelText("Scan").focus();
    enter(screen.getByLabelText("Scan"));
    expect(scan).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Scan")).toHaveFocus();
    enter(screen.getByLabelText("Qty"));
    expect(scan).toHaveBeenCalledTimes(2);
  });
  it("is a new line in a long text box", () => {
    form();
    expect(enter(screen.getByLabelText("Note"))).toBe(true);
  });
  it("stays the browser's own in any other form (a scan form that submits)", () => {
    render(<main><form><input aria-label="Count scan" /><button type="submit">Add</button></form></main>);
    expect(enter(screen.getByLabelText("Count scan"))).toBe(true);
  });
});

describe("Ctrl+S", () => {
  it("saves the form once, also while typing", async () => {
    const save = vi.fn(async () => null);
    render(<MemoryRouter><main><FormPage title="New item" backTo="/" backLabel="Items" onCancel={() => {}} onSubmit={save}><Input aria-label="Name" /></FormPage></main></MemoryRouter>);
    screen.getByLabelText("Name").focus();
    expect(fireEvent.keyDown(screen.getByLabelText("Name"), { key: "s", ctrlKey: true })).toBe(false);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  });
  it("saves the box on top, not the page behind it, and never presses a red button", async () => {
    const page = vi.fn(async () => null);
    const cancelOrder = vi.fn(async () => null);
    render(<MemoryRouter><main><FormPage title="Order" backTo="/" backLabel="Orders" onCancel={() => {}} onSubmit={page}><Input aria-label="Name" /></FormPage></main>
      <FormDialog open onOpenChange={() => {}} title="Cancel this order" submitLabel="Cancel order" destructive onSubmit={cancelOrder}><Input aria-label="Why" /></FormDialog></MemoryRouter>);
    fireEvent.keyDown(screen.getByLabelText("Why"), { key: "s", ctrlKey: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(page).not.toHaveBeenCalled();
    expect(cancelOrder).not.toHaveBeenCalled();
  });
});

describe("page keys", () => {
  it("F1 and Ctrl+K work while typing; Alt+C presses New; / goes to the list's search", () => {
    const add = vi.fn();
    render(<MemoryRouter><main><PageHead title="Items" actions={<><Button variant="outline">Print</Button><Button onClick={add}>New item</Button></>} />
      <div data-list-card=""><div data-list-filters=""><input aria-label="Find" /></div></div></main></MemoryRouter>);
    const box = screen.getByLabelText("Find");
    fireEvent.keyDown(box, { key: "F1" });
    fireEvent.keyDown(box, { key: "k", ctrlKey: true });
    expect([help.mock.calls.length, search.mock.calls.length]).toEqual([1, 1]);
    fireEvent.keyDown(document.body, { key: "c", altKey: true });
    expect(add).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document.body, { key: "/" });
    expect(box).toHaveFocus();
  });
  it("arrows move over the rows of a list and Enter opens the row", () => {
    const open = vi.fn();
    render(<main><div data-list-card=""><table><tbody><tr onClick={() => open(1)}><td>One</td></tr><tr onClick={() => open(2)}><td>Two</td></tr></tbody></table></div></main>);
    fireEvent.keyDown(document.body, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(open.mock.calls).toEqual([[2]]);
  });
  it("leaves function keys and Ctrl+A alone", () => {
    render(<main><input aria-label="Box" /></main>);
    for (const key of ["F2", "F4", "F6", "F9", "F10", "F12"]) expect(fireEvent.keyDown(screen.getByLabelText("Box"), { key })).toBe(true);
    expect(fireEvent.keyDown(document.body, { key: "a", ctrlKey: true })).toBe(true);
  });
});
