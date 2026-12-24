import { fireEvent, render, screen } from "@testing-library/react";
import { FileText, Layers } from "lucide-react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { DetailTabs } from "@/components/DetailTabs";
import { FilterSelect } from "@/components/FilterSelect";
import { HubTabs } from "@/components/HubTabs";
import { PaginationBar } from "@/components/PaginationBar";
import { RecordCombobox } from "@/components/RecordCombobox";
import { RowActionsMenu } from "@/components/RowActionsMenu";
import { ListTabs } from "@/components/raymond/ListTabs";
import { BigButton, Chips } from "@/components/mobile/Mobile";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    permissions: ["schools.view", "masters.view", "sales.view", "stalls.manage"],
  }),
}));

describe("tabs and shared controls never cut labels", () => {
  it("keeps ListTabs wrapped cleanly with full labels and visible counts", () => {
    const onChange = vi.fn();
    const { container } = render(
      <ListTabs
        ariaLabel="Purchase tabs"
        value="open"
        onValueChange={onChange}
        tabs={[
          { value: "open", label: "Open purchase orders", count: 14 },
          { value: "pending_grn", label: "Awaiting goods receipt & quality check", count: 3 },
        ]}
      />,
    );
    const list = screen.getByRole("tablist", { name: "Purchase tabs" });
    expect(list.className).toContain("flex-wrap");
    expect(list.className).toContain("max-w-full");
    expect(container.querySelectorAll(".truncate")).toHaveLength(0);

    const second = screen.getByRole("tab", { name: /Awaiting goods receipt/ });
    expect(second).toHaveTextContent("3");
    fireEvent.click(second);
    expect(onChange).toHaveBeenCalledWith("pending_grn");
  });

  it("keeps DetailTabs scrollable without shrinking or cutting labels and counts", () => {
    const { container } = render(
      <DetailTabs
        value="overview"
        onValueChange={() => {}}
        tabs={[
          { value: "overview", label: "Overview", icon: FileText, count: 12 },
          { value: "materials", label: "Fabric & accessories issued", icon: Layers, count: 4 },
        ]}
      />,
    );
    const list = screen.getByRole("tablist", { name: "Record details" });
    expect(list.className).toContain("overflow-x-auto");
    expect(list.className).toContain("flex-nowrap");
    expect(container.querySelectorAll(".truncate")).toHaveLength(0);

    for (const tab of screen.getAllByRole("tab")) {
      expect(tab.className).toContain("shrink-0");
      expect(tab.className).toContain("whitespace-nowrap");
    }
    expect(screen.getByRole("tab", { name: /Fabric & accessories issued/ })).toHaveTextContent("4");
  });

  it("allows ui/tabs TabsList to wrap and triggers to avoid clipping on small screens", () => {
    const { container } = render(
      <Tabs defaultValue="a">
        <TabsList>
          <TabsTrigger value="a">First section</TabsTrigger>
          <TabsTrigger value="b">Second longer section title</TabsTrigger>
        </TabsList>
      </Tabs>,
    );
    const list = screen.getByRole("tablist");
    expect(list.className).toContain("flex-wrap");
    expect(list.className).toContain("h-auto");
    expect(list.className).toContain("min-h-10");
    expect(container.querySelectorAll(".truncate")).toHaveLength(0);

    const trigger = screen.getByRole("tab", { name: "Second longer section title" });
    expect(trigger.className).toContain("max-w-full");
    expect(trigger.className).toContain("max-sm:whitespace-normal");
  });

  it("renders HubTabs in a wrapping list without truncating titles", () => {
    const { container } = render(
      <MemoryRouter initialEntries={["/schools"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <HubTabs hub="schools" />
      </MemoryRouter>,
    );
    const nav = screen.getByRole("navigation", { name: "Schools pages" });
    const list = nav.querySelector("ol")!;
    expect(list.className).toContain("flex-wrap");
    expect(container.querySelectorAll(".truncate")).toHaveLength(0);

    const link = screen.getByRole("link", { name: "Stalls & Live Counters" });
    expect(link.className).toContain("max-w-full");
    expect(link).not.toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "School 360" })).toHaveAttribute("aria-current", "page");
  });

  it("keeps Button non-shrinking on desktop while allowing mobile wrapping", () => {
    render(<Button>Record GST Invoice & Print</Button>);
    const btn = screen.getByRole("button", { name: "Record GST Invoice & Print" });
    expect(btn.className).toContain("shrink-0");
    expect(btn.className).toContain("whitespace-nowrap");
    expect(btn.className).toContain("max-sm:whitespace-normal");
    expect(btn.className).toContain("max-w-full");
  });

  it("does not lock multi-digit PaginationBar page buttons or Select triggers to fixed narrow widths", () => {
    render(
      <PaginationBar
        page={123}
        totalPages={1234}
        total={25000}
        perPage={25}
        onPage={() => {}}
        onPerPage={() => {}}
      />,
    );
    const page1234 = screen.getByRole("button", { name: "Page 1234" });
    expect(page1234.className).toContain("w-auto");
    expect(page1234.className).toContain("min-w-9");
    expect(screen.getByRole("combobox").className).toContain("min-w-[4.5rem]");
  });

  it("avoids line-clamp-1 clipping on ui/select SelectTrigger and SearchSelect/FilterSelect", () => {
    render(
      <div>
        <Select value="long" onValueChange={() => {}}>
          <SelectTrigger aria-label="Plain select">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="long">Very detailed statutory status description</SelectItem>
          </SelectContent>
        </Select>
        <FilterSelect
          icon={FileText}
          value="settled"
          onChange={() => {}}
          allLabel="All balances"
          options={[{ value: "settled", label: "Settled and outstanding" }]}
        />
      </div>,
    );
    const plain = screen.getByRole("combobox", { name: "Plain select" });
    expect(plain.className).not.toContain("line-clamp-1");
    expect(plain.className).toContain("h-auto");

    const filter = screen.getByRole("combobox", { name: "All balances" });
    expect(filter).toHaveTextContent("Settled and outstanding");
    expect(filter.className).toContain("h-auto");
    expect(filter.className).toContain("w-auto");
  });

  it("allows Mobile Chips and BigButton to show full labels without clipping", () => {
    render(
      <div>
        <Chips
          value="open"
          onChange={() => {}}
          options={[
            { value: "open", label: "Today's dispatches", count: 8 },
            { value: "all", label: "Completed", count: 21 },
          ]}
        />
        <BigButton>Confirm delivery handover & collect balance</BigButton>
      </div>,
    );
    const chip = screen.getByRole("tab", { name: /Today's dispatches/ });
    expect(chip.className).toContain("shrink-0");
    expect(chip.className).toContain("whitespace-nowrap");
    const big = screen.getByRole("button", { name: "Confirm delivery handover & collect balance" });
    expect(big.className).toContain("min-h-14");
    expect(big.className).toContain("whitespace-normal");
  });

  it("gives RecordCombobox full hover titles on placeholder and value and unwraps options", () => {
    const options = [{ value: "1", label: "Karur Warehouse & Office", hint: "Main dispatch hub" }];
    const { rerender, unmount } = render(
      <RecordCombobox
        aria-label="Dispatch location"
        value=""
        onChange={() => {}}
        placeholder="Choose a location"
        options={options}
      />,
    );
    expect(screen.getByTitle("Choose a location")).toBeInTheDocument();

    rerender(
      <RecordCombobox
        aria-label="Dispatch location"
        value="1"
        onChange={() => {}}
        placeholder="Choose a location"
        options={options}
      />,
    );
    expect(screen.getByTitle("Karur Warehouse & Office · Main dispatch hub")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("combobox", { name: /Dispatch location/i }));
    const optionText = screen.getAllByText("Karur Warehouse & Office").find((el) => el.closest("[cmdk-item]"))!;
    expect(optionText.className).not.toContain("truncate");
    expect(optionText.className).toContain("break-words");
    fireEvent.click(optionText);
    unmount();
  });

  it("widens RowActionsMenu dropdown content instead of capping to w-44", () => {
    const { container, unmount } = render(
      <RowActionsMenu>
        <DropdownMenuItem>Generate e-way bill & mark dispatched</DropdownMenuItem>
      </RowActionsMenu>,
    );
    const menuTrigger = container.querySelector("button")!;
    fireEvent.keyDown(menuTrigger, { key: "Enter" });
    const item = screen.getByText("Generate e-way bill & mark dispatched");
    const menu = item.closest('[role="menu"]')!;
    expect(menu.className).not.toContain("w-44");
    expect(menu.className).toContain("w-max");
    fireEvent.keyDown(menu, { key: "Escape" });
    unmount();
  });
});
