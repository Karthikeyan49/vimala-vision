import { fireEvent, render, screen, within } from "@testing-library/react";
import { HandCoins, IndianRupee, Truck } from "lucide-react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { RowActionsMenu } from "@/components/RowActionsMenu";
import { DateRangeInput } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { oneOf } from "@/lib/format";
import { fmtValue } from "@/lib/intelligence";
import { ActionBar } from "./ActionBar";
import { oneCurrent, Pipeline, type Step } from "./Pipeline";
import { figureIcon } from "./sectionIcon";

const steps = (...states: Step["state"][]): Step[] => states.map((state, i) => ({ key: String(i), title: `Step ${i + 1}`, state }));

describe("Pipeline", () => {
  it("keeps one current step, the first that is not finished; what began later is part done", () => {
    expect(oneCurrent(steps("done", "current", "current", "todo", "current")).map((s) => s.state)).toEqual(["done", "current", "part", "todo", "part"]);
    expect(oneCurrent(steps("done", "skipped", "todo", "current")).map((s) => s.state)).toEqual(["done", "skipped", "current", "part"]);
  });
  it("leaves a finished, a cancelled and a not yet started record alone", () => {
    for (const s of [steps("done", "done"), steps("done", "stopped", "todo"), steps("todo", "todo")]) expect(oneCurrent(s)).toEqual(s);
  });
  it("tells a screen reader the same", () => {
    const { container } = render(<MemoryRouter><Pipeline label="Work card" steps={steps("done", "current", "current")} /></MemoryRouter>);
    expect(container.querySelectorAll("[aria-current=step]")).toHaveLength(1);
    expect(screen.getByText(/Part done/)).toBeInTheDocument();
  });
});

describe("Number cards", () => {
  it("gives money a money icon and goods a truck", () => {
    expect(figureIcon("Received", "₹1,200.00")).toBe(HandCoins);
    expect(figureIcon("Received", "40 pcs")).toBe(Truck);
    expect(figureIcon("Order total", "₹1,200.00")).toBe(IndianRupee);
    expect(figureIcon("Supplier", "₹50.00")).toBe(IndianRupee);
  });
});

describe("ActionBar", () => {
  const many = ["One", "Two", "Three", "Four", "Five"];
  it("puts the buttons that do not fit into the page's own menu", () => {
    const five = vi.fn();
    render(<ActionBar mainLast>
      <Button>Main</Button>
      {many.map((n) => <Button key={n} variant="outline" onClick={n === "Five" ? five : undefined}>{n}</Button>)}
      <RowActionsMenu ariaLabel="Record actions"><DropdownMenuItem>Own line</DropdownMenuItem></RowActionsMenu>
      <Button variant="destructiveOutline">Cancel order</Button>
    </ActionBar>);
    const menus = screen.getAllByRole("button").filter((b) => b.getAttribute("aria-haspopup"));
    expect(menus).toHaveLength(1);
    fireEvent.keyDown(menus[0], { key: "Enter" });
    const names = within(screen.getByRole("menu")).getAllByRole("menuitem").map((i) => i.textContent);
    expect(names).toEqual(["Own line", "Two", "Three", "Four", "Five", "Cancel order"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Five" }));
    expect(five).toHaveBeenCalledTimes(1);
  });
  it("shows More when the page has no menu of its own", () => {
    render(<ActionBar>{many.map((n) => <Button key={n} variant="outline">{n}</Button>)}</ActionBar>);
    expect(screen.getByRole("button", { name: "More actions" })).toBeInTheDocument();
  });
});

describe("Words and dates", () => {
  it("says one order, one entry, one person", () => {
    expect(["orders", "entries", "dispatches", "batches", "people", "staff", "expenses", "RFQs", "school job cards", "cheques"].map(oneOf))
      .toEqual(["order", "entry", "dispatch", "batch", "person", "staff", "expense", "RFQ", "school job card", "cheque"]);
  });
  it("writes the assistant's money with the rupee sign", () => {
    expect(fmtValue(125000, "money")).toBe("₹1,25,000");
  });
  it("offers This week and Last month on the calendar of a From and To pair", () => {
    const onChange = vi.fn();
    render(<DateRangeInput from="" to="" presets={["month"]} onChange={onChange} />);
    expect(screen.queryByRole("button", { name: "Last month" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("textbox", { name: "From" }));
    expect(screen.getByRole("button", { name: "This week" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Last month" }));
    const [from, to] = onChange.mock.calls[0];
    expect(from).toMatch(/-01$/);
    expect(to > from && to.slice(0, 7) === from.slice(0, 7)).toBe(true);
    expect(screen.queryByRole("button", { name: "This week" })).not.toBeInTheDocument();
  });
});
