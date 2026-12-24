import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LineEditor } from "@/components/erp/LineEditor";
import { MiniTable } from "@/components/erp/RecordDrawer";
import { MoneyInput, NumberStepper, PercentInput } from "@/components/forms";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, NativeSelect } from "./Field";

/** UI guide §5 "label every field": the label around a control names it, with no ids passed by hand. */
describe("a Field names the control inside it", () => {
  it("names text boxes, money, counts, percentages and dropdowns by the Field's label", () => {
    render(
      <>
        <Field label="Supplier name"><Input value="" onChange={() => undefined} /></Field>
        <Field label="Notes" hint="Shown on the PO"><Textarea value="" onChange={() => undefined} /></Field>
        <Field label="Rate (₹)"><MoneyInput value="" onChange={() => undefined} /></Field>
        <Field label="Lead time (days)"><NumberStepper uom="days" value="" onChange={() => undefined} /></Field>
        <Field label="Discount %"><PercentInput value="" onChange={() => undefined} /></Field>
        <Field label="GST rate"><NativeSelect value="5" onChange={() => undefined} options={[{ value: "5", label: "5%" }, { value: "12", label: "12%" }]} /></Field>
      </>,
    );
    expect(screen.getByRole("textbox", { name: "Supplier name" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Notes" })).toHaveAccessibleDescription("Shown on the PO");
    expect(screen.getByRole("textbox", { name: "Rate (₹)" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Lead time (days)" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Discount %" })).toBeInTheDocument();
    // A dropdown is named by its label and its chosen value.
    expect(screen.getByRole("combobox", { name: /GST rate.*5%/ })).toBeInTheDocument();
  });

  it("keeps a control's own aria-label", () => {
    render(<Field label="Qty"><NumberStepper aria-label="Qty of size 32" value="" onChange={() => undefined} /></Field>);
    expect(screen.getByRole("textbox", { name: "Qty of size 32" })).toBeInTheDocument();
  });

  it("names the boxes in a line table by their column heading", () => {
    render(
      <LineEditor<{ qty: string; rate: string }> lines={[{ qty: "2", rate: "10" }]} onChange={() => undefined}
        columns={[
          { label: "Qty", render: (l) => <NumberStepper value={l.qty} onChange={() => undefined} /> },
          { label: "Rate ₹", render: (l) => <MoneyInput value={l.rate} onChange={() => undefined} /> },
        ]} />,
    );
    expect(screen.getByRole("textbox", { name: "Qty" })).toHaveValue("2");
    expect(screen.getByRole("textbox", { name: "Rate ₹" })).toHaveValue("10");
  });

  it("names the boxes in a drawer's small table by their column heading", () => {
    render(<MiniTable rows={[{ id: 1 }]} columns={[{ label: "Item", render: () => "Shirt" }, { label: "Now", render: () => <NumberStepper value="" onChange={() => undefined} /> }]} />);
    expect(screen.getByRole("textbox", { name: "Now" })).toBeInTheDocument();
  });

  it("does not name a pop-up's fields after the field that opened it", () => {
    render(
      <Field label="Supplier">
        <Dialog open>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>New supplier</DialogTitle>
            <Field label="Name"><Input value="" onChange={() => undefined} /></Field>
            <Input aria-label="Search" value="" onChange={() => undefined} />
            <Input value="" onChange={() => undefined} placeholder="unlabelled" />
          </DialogContent>
        </Dialog>
      </Field>,
    );
    expect(screen.getByRole("textbox", { name: "Name" })).toBeInTheDocument();
    expect(screen.getByPlaceholderText("unlabelled")).not.toHaveAttribute("aria-labelledby");
  });
});
