import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Button } from "@/components/ui/button";
import { RecordCombobox } from "@/components/RecordCombobox";
import { FieldGroup } from "@/components/forms";
import { LineEditor } from "@/components/erp/LineEditor";

describe("Button variants and form triggers", () => {
  it("renders outline with blue tint, destructiveOutline with red tint, and default as solid primary", () => {
    render(
      <div>
        <Button>Save</Button>
        <Button variant="outline">Export</Button>
        <Button variant="destructiveOutline">Remove</Button>
        <Button variant="field">Pick value</Button>
      </div>,
    );

    const save = screen.getByRole("button", { name: "Save" });
    expect(save.className).toContain("bg-primary");
    expect(save.className).toContain("text-primary-foreground");

    const exp = screen.getByRole("button", { name: "Export" });
    expect(exp.className).toContain("bg-primary/[0.04]");
    expect(exp.className).toContain("border-primary/30");

    const rem = screen.getByRole("button", { name: "Remove" });
    expect(rem.className).toContain("bg-destructive/[0.04]");
    expect(rem.className).toContain("border-destructive/30");

    const field = screen.getByRole("button", { name: "Pick value" });
    expect(field.className).toContain("border-input");
    expect(field.className).toContain("bg-card");
    expect(field.className).not.toContain("bg-primary");
  });

  it("keeps RecordCombobox triggers neutral like form fields", () => {
    render(
      <RecordCombobox
        aria-label="Supplier"
        value=""
        onChange={() => {}}
        options={[{ value: "1", label: "Raymond Mills" }]}
      />,
    );

    const trigger = screen.getByRole("combobox", { name: "Supplier" });
    expect(trigger.className).toContain("border-input");
    expect(trigger.className).toContain("bg-field");
    expect(trigger.className).not.toContain("bg-primary/10");
    expect(trigger.className).not.toContain("border-primary/35");
  });

  it("renders FieldGroup Show/Hide as a blue-tinted pill while preserving expanded state", () => {
    render(
      <FieldGroup title="More details" collapsible>
        <p>Inner content</p>
      </FieldGroup>,
    );

    const toggle = screen.getByRole("button", { name: /More details/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const showPill = screen.getByText("Show");
    expect(showPill.className).toContain("rounded-full");
    expect(showPill.className).toContain("bg-primary/10");
    expect(showPill.className).toContain("border-primary/35");

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Hide").className).toContain("rounded-full");
  });

  it("U20: LineEditor Remove line button uses red destructiveOutline styling instead of blue outline", () => {
    render(
      <LineEditor
        lines={[{ label: "Shirt A" }, { label: "Shirt B" }]}
        blank={() => ({ label: "" })}
        onChange={() => undefined}
        columns={[{ label: "Item", render: (l) => <span>{l.label}</span> }]}
      />,
    );

    const removeButtons = screen.getAllByRole("button", { name: "Remove line" });
    expect(removeButtons).toHaveLength(2);
    for (const btn of removeButtons) {
      expect(btn.className).toContain("bg-destructive/[0.04]");
      expect(btn.className).toContain("border-destructive/30");
      expect(btn.className).not.toContain("bg-primary/10");
    }
  });
});
