import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { RecordCombobox } from "./RecordCombobox";

const options = Array.from({ length: 30 }, (_, i) => ({ value: String(i + 1), label: `Item ${i + 1}` }));
const open = () => fireEvent.click(screen.getByRole("combobox"));
afterEach(() => vi.unstubAllGlobals());

describe("RecordCombobox paging", () => {
  it("shows an accessible status and a reachable Show more button inside the list", () => {
    const more = vi.fn();
    render(<RecordCombobox value="" options={options} onChange={vi.fn()} onSearch={vi.fn()} hasMore total={105} onLoadMore={more} />);
    open();
    const list = screen.getByRole("listbox");
    const status = within(list).getByRole("status");
    expect(status).toHaveTextContent("Showing 30 of 105 — type to narrow");
    expect(status).toHaveAttribute("aria-live", "polite");
    const button = within(list).getByRole("button", { name: "Show more" });
    button.focus();
    expect(button).toHaveFocus();
    fireEvent.click(button);
    expect(more).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("listbox")).toBeVisible();
  });

  it("appends the next page and removes the footer when all options are loaded", () => {
    const more = vi.fn();
    const props = { value: "", options, onChange: vi.fn(), onSearch: vi.fn(), onLoadMore: more, hasMore: true, total: 31 };
    const { rerender } = render(<RecordCombobox {...props} />);
    open();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(more).toHaveBeenCalledTimes(1);
    rerender(<RecordCombobox {...props} options={[...options, { value: "31", label: "Item 31" }]} hasMore={false} />);
    expect(screen.getAllByRole("option")).toHaveLength(31);
    expect(screen.queryByRole("button", { name: "Show more" })).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("preserves loaded options and disables Show more while appending", () => {
    const more = vi.fn();
    render(<RecordCombobox value="" options={options} onChange={vi.fn()} onSearch={vi.fn()} onLoadMore={more} hasMore total={60} loading />);
    open();
    expect(screen.getAllByRole("option")).toHaveLength(30);
    expect(screen.getByRole("listbox")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Show more" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(more).not.toHaveBeenCalled();
  });

  it("does not show a footer for an existing local combobox", () => {
    const change = vi.fn();
    render(<RecordCombobox value="" options={options.slice(0, 2)} onChange={change} />);
    open();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show more" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("option", { name: "Item 2" }));
    expect(change).toHaveBeenCalledWith("2");
  });

  it("loads when ArrowDown reaches the last enabled option without wrapping", () => {
    const more = vi.fn();
    render(<RecordCombobox value="" options={options.slice(0, 2)} onChange={vi.fn()} onSearch={vi.fn()} onLoadMore={more} hasMore total={40} />);
    open();
    const last = screen.getByRole("option", { name: "Item 2" });
    fireEvent.pointerMove(last);
    expect(last).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(screen.getByPlaceholderText("Type to search…"), { key: "ArrowDown" });
    expect(more).toHaveBeenCalledTimes(1);
    expect(last).toHaveAttribute("aria-selected", "true");
  });

  it("observes a sentinel near the bottom and disconnects when closed", () => {
    let callback!: IntersectionObserverCallback;
    const observe = vi.fn();
    const disconnect = vi.fn();
    const constructor = vi.fn();
    vi.stubGlobal("IntersectionObserver", class {
      constructor(cb: IntersectionObserverCallback, opts: IntersectionObserverInit) { callback = cb; constructor(opts); }
      observe = observe;
      disconnect = disconnect;
    });
    const more = vi.fn();
    const { unmount } = render(<RecordCombobox value="" options={options} onChange={vi.fn()} onSearch={vi.fn()} onLoadMore={more} hasMore total={105} />);
    open();
    expect(constructor).toHaveBeenCalledWith({ root: screen.getByRole("listbox"), rootMargin: "0px 0px 80px 0px" });
    expect(observe).toHaveBeenCalledTimes(1);
    act(() => callback([{ isIntersecting: false }] as IntersectionObserverEntry[], {} as IntersectionObserver));
    expect(more).not.toHaveBeenCalled();
    act(() => callback([{ isIntersecting: true }] as IntersectionObserverEntry[], {} as IntersectionObserver));
    expect(more).toHaveBeenCalledTimes(1);
    unmount();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});

describe("RecordCombobox + New action (QA1-S1)", () => {
  it("leaves focus in the dialog that its action opens, not on the box behind it", async () => {
    vi.useFakeTimers();
    function Harness() {
      const [dialog, setDialog] = useState(false);
      return (
        <>
          <RecordCombobox value="" options={options} onChange={vi.fn()} action={{ label: "New item", onSelect: () => setDialog(true) }} />
          <Dialog open={dialog} onOpenChange={setDialog}>
            <DialogContent aria-describedby={undefined}>
              <DialogTitle>New garment</DialogTitle>
              <input aria-label="Item name" />
            </DialogContent>
          </Dialog>
        </>
      );
    }
    render(<Harness />);
    open();
    fireEvent.click(screen.getByRole("button", { name: "New item" }));
    await act(async () => { vi.runAllTimers(); });
    const dialog = screen.getByRole("dialog");
    expect(dialog.contains(document.activeElement)).toBe(true);
    vi.useRealTimers();
  });
});
