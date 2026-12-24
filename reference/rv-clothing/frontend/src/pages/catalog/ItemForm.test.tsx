import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Profiler, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { blankItem, ItemFormDialog, type ItemFormState } from "./ItemForm";

const { postItem, permissions } = vi.hoisted(() => ({
  postItem: vi.fn().mockResolvedValue({ data: { id: 42 } }),
  permissions: { prices: false },
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ can: (permission: string) => permission === "prices.manage" && permissions.prices }),
}));
vi.mock("@/lib/api/admin", () => ({ api: { post: postItem } }));

vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({ itemCategories: [], schools: [], options: () => [] }),
}));

vi.mock("@/lib/api/client", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/api/client")>(),
  apiFetch: vi.fn().mockResolvedValue({}),
}));

function ItemPopup({ initial = blankItem() }: { initial?: ItemFormState }) {
  const [form, setForm] = useState<ItemFormState | null>(initial);
  return form && <ItemFormDialog form={form} setForm={setForm} editId={null} onDone={vi.fn()} title="New garment for this PO" />;
}

function clickAsUser(button: HTMLElement) {
  act(() => {
    button.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    button.focus();
    button.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    button.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
    button.click();
  });
}

describe("New item for a purchase order", () => {
  it("uses one native scroll area and does not render on scroll", () => {
    const onRender = vi.fn();
    render(<Profiler id="item" onRender={onRender}><ItemPopup /></Profiler>);
    const dialog = screen.getByRole("dialog");
    const scrolling = dialog.querySelectorAll(".overflow-y-auto, .overflow-auto, .overflow-y-scroll");
    expect(dialog).toHaveClass("inset-0", "overflow-visible");
    expect(scrolling).toHaveLength(1);
    expect(scrolling[0]).toHaveClass("overscroll-contain", "[scrollbar-gutter:stable]");
    expect(scrolling[0]).toContainElement(screen.getByRole("textbox", { name: /^Item name/ }));
    expect(scrolling[0]).not.toContainElement(screen.getByRole("button", { name: "Create item" }));
    expect(document.querySelector(".eco-float-scroll")).toBeNull();

    onRender.mockClear();
    act(() => {
      scrolling[0].scrollTop = 200;
      scrolling[0].dispatchEvent(new Event("scroll"));
    });
    expect(scrolling[0].scrollTop).toBe(200);
    expect(onRender).not.toHaveBeenCalled();
  });

  it("selects School in one click when another picker is open and a client was selected", async () => {
    render(<ItemPopup initial={{ ...blankItem(), party_id: 8, client_name: "Acme" }} />);
    expect(screen.getByRole("radio", { name: "A corporate client" })).toBeChecked();
    const school = screen.getByRole("radio", { name: "A school" });
    const dialog = screen.getByRole("dialog");
    clickAsUser(screen.getByRole("combobox", { name: /Category \/ style/ }));
    expect(dialog).toContainElement(await screen.findByRole("listbox"));
    expect(dialog).toHaveStyle({ pointerEvents: "auto" });
    clickAsUser(school);
    expect(school).toBeChecked();
    expect(screen.getByRole("combobox", { name: /^School / })).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: /^Corporate client / })).not.toBeInTheDocument();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});

describe("Item size details", () => {
  it.each([true, false])("saves size details once with price permission %s", async (canPrice) => {
    permissions.prices = canPrice;
    postItem.mockClear();
    try {
      render(<ItemPopup initial={{ ...blankItem(), name: "School shirt", sku: "TEST-SHIRT", category: "Shirt", sizes: ["28", "30"] }} />);
      fireEvent.change(screen.getByLabelText("Barcode for size 30"), { target: { value: "0123456789012" } });
      if (canPrice) {
        fireEvent.change(screen.getByLabelText("Selling price for size 30"), { target: { value: "545.50" } });
      } else {
        expect(screen.queryByLabelText("Selling price for size 30")).not.toBeInTheDocument();
      }
      fireEvent.click(screen.getByRole("button", { name: "Create item" }));
      await waitFor(() => expect(postItem).toHaveBeenCalledTimes(1));
      expect(postItem).toHaveBeenCalledWith("/items", expect.objectContaining({
        sizes: ["28", { size: "30", barcode: "0123456789012", ...(canPrice ? { rate: 545.5 } : {}) }],
      }), { idempotencyKey: expect.any(String) });
    } finally {
      permissions.prices = false;
    }
  });
});
