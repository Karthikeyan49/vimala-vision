import { act, fireEvent, render, screen } from "@testing-library/react";
import { Layers, Package, Scissors, Shirt, Sparkles } from "lucide-react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { CodeInput, DateInput, DateRangeInput, PercentInput, PhoneInput } from "./inputs";
import { ChoiceChips, MoneyInput, NumberStepper, SegmentedControl, SizeQtyGrid } from "./index";
import { DialogHost } from "@/components/erp/DialogHost";
import { askReason, confirmAction } from "@/lib/confirm";
import { todayIso } from "@/lib/format";

it("focuses a newly saved size when it loads and keeps the other quantities", () => {
  const grid = (sizes: string[]) => (
    <SizeQtyGrid sizes={sizes.map((key) => ({ key, label: key }))} values={{ M: "7" }}
      onChange={() => undefined} autoFocus focusKey="XL" />
  );
  const { rerender } = render(grid(["M", "L"]));
  rerender(grid(["M", "L", "XL"]));
  expect(screen.getByLabelText("Size XL")).toHaveFocus();
  expect(screen.getByLabelText("Size M")).toHaveValue("7");
});

/** Each input must hand the API the same string a plain box would, only cleaner. */
function Harness({ make }: { make: (v: string, set: (v: string) => void) => JSX.Element }) {
  const [v, setV] = useState("");
  return <>{make(v, setV)}<output data-testid="v">{v}</output></>;
}
const typeInto = (el: HTMLElement, text: string) => fireEvent.change(el, { target: { value: text } });

describe("field inputs", () => {
  it("keeps a phone to ten digits and drops a +91 prefix", () => {
    render(<Harness make={(v, set) => <PhoneInput value={v} onChange={set} />} />);
    typeInto(screen.getByRole("textbox"), "+91 98420-12345");
    expect(screen.getByTestId("v").textContent).toBe("9842012345");
  });

  it("refuses a percentage over the limit and a third decimal", () => {
    render(<Harness make={(v, set) => <PercentInput value={v} onChange={set} />} />);
    const box = screen.getByRole("textbox");
    typeInto(box, "12.5");
    expect(screen.getByTestId("v").textContent).toBe("12.5");
    typeInto(box, "120");
    typeInto(box, "12.555");
    expect(screen.getByTestId("v").textContent).toBe("12.5");
  });

  it("writes a code in capitals, cut at its length", () => {
    render(<Harness make={(v, set) => <CodeInput value={v} onChange={set} length={10} />} />);
    typeInto(screen.getByRole("textbox"), "abcde 1234f99");
    expect(screen.getByTestId("v").textContent).toBe("ABCDE1234F");
  });

  it("fills today from a date preset", () => {
    render(<Harness make={(v, set) => <DateInput value={v} onChange={set} presets={["today"]} />} />);
    fireEvent.click(screen.getByRole("textbox"));
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(screen.getByTestId("v").textContent).toBe(todayIso());
  });

  it("shows and reads a date day first, and forgets a half-typed one", () => {
    render(<Harness make={(v, set) => <DateInput value={v} onChange={set} min="2026-01-01" />} />);
    const box = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "24-12-2026" } });
    expect(screen.getByTestId("v").textContent).toBe("2026-12-24");
    expect(box).toHaveValue("24-12-2026");
    fireEvent.change(box, { target: { value: "31-02-2026" } });
    fireEvent.blur(box);
    expect(box).toHaveValue("24-12-2026");
    fireEvent.change(box, { target: { value: "05/01/27" } });
    fireEvent.blur(box);
    expect(screen.getByTestId("v").textContent).toBe("2027-01-05");
    fireEvent.change(box, { target: { value: "31-12-2025" } });
    expect(box.validationMessage).toBe("Not before 01-01-2026");
    fireEvent.change(box, { target: { value: "" } });
    expect(screen.getByTestId("v").textContent).toBe("");
  });

  it("sets both ends of a range from one preset", () => {
    let got: [string, string] = ["", ""];
    render(<DateRangeInput from="" to="" onChange={(a, b) => { got = [a, b]; }} presets={["month"]} />);
    fireEvent.click(screen.getByRole("button", { name: "This month" }));
    expect(got).toEqual([todayIso().slice(0, 8) + "01", todayIso()]);
  });
});

describe("confirmAction / askReason", () => {
  it("resolves true on the confirm button and false on cancel", async () => {
    render(<DialogHost />);
    let p!: Promise<boolean>;
    act(() => { p = confirmAction({ title: "Delete the role Cutter?", confirmLabel: "Delete", destructive: true }); });
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await expect(p).resolves.toBe(true);
    act(() => { p = confirmAction({ title: "Remove the logo?" }); });
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await expect(p).resolves.toBe(false);
  });

  it("needs a reason before it can be sent, and gives null when cancelled", async () => {
    render(<DialogHost />);
    let p!: Promise<string | null>;
    act(() => { p = askReason({ title: "Cancel this cheque", submit: "Cancel cheque" }); });
    const send = await screen.findByRole("button", { name: "Cancel cheque" });
    expect(send).toBeDisabled();
    typeInto(screen.getByRole("textbox"), "  Bounced  ");
    fireEvent.click(send);
    await expect(p).resolves.toBe("Bounced");
    act(() => { p = askReason({ title: "Why?" }); });
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await expect(p).resolves.toBeNull();
  });
});

describe("limits and signs", () => {
  it("keeps a form from submitting while a money box is over its max, as a number box did", () => {
    render(<form data-testid="f"><MoneyInput value="1500" onChange={() => {}} min={0.01} max={1250} /></form>);
    const form = screen.getByTestId("f") as HTMLFormElement;
    expect(form.checkValidity()).toBe(false);
    expect(screen.getByRole("textbox")).toHaveAttribute("title", expect.stringContaining("Not more than"));
  });

  it("lets the same form submit once the amount is within the limits", () => {
    render(<form data-testid="f"><MoneyInput value="1250" onChange={() => {}} min={0.01} max={1250} /></form>);
    expect((screen.getByTestId("f") as HTMLFormElement).checkValidity()).toBe(true);
  });

  it("takes a minus sign only where allowed", () => {
    render(<Harness make={(v, set) => <NumberStepper value={v} onChange={set} allowNegative uom="pc" />} />);
    typeInto(screen.getByRole("textbox"), "-5");
    expect(screen.getByTestId("v").textContent).toBe("-5");
  });

  it("steps with the small arrows at the right, and stops at its limits", () => {
    render(<Harness make={(v, set) => <NumberStepper value={v} onChange={set} uom="pc" max={2} />} />);
    const more = screen.getByRole("button", { name: "More" });
    const less = screen.getByRole("button", { name: "Less" });
    expect(less).toBeDisabled();                       // nothing below 0
    fireEvent.click(more); fireEvent.click(more);
    expect(screen.getByTestId("v").textContent).toBe("2");
    expect(more).toBeDisabled();                       // nothing above max
    fireEvent.click(less);
    expect(screen.getByTestId("v").textContent).toBe("1");
    expect(screen.getByText("pcs")).toBeInTheDocument(); // the unit sits beside the figure
  });

  it("sizes the number boxes to their value outside a table, and lets a table column size them inside one", () => {
    render(<><NumberStepper value="" onChange={() => {}} /><MoneyInput value="" onChange={() => {}} /><PercentInput value="" onChange={() => {}} /></>);
    const boxes = screen.getAllByRole("textbox").map((b) => b.closest("[data-kind]")!);
    expect(boxes.map((b) => b.getAttribute("data-kind"))).toEqual(["stepper", "money", "percent"]);
    for (const b of boxes) expect(b.className).toMatch(/max-w-\[var\(--field-cap,\d+rem\)\].*\[td_&\]:max-w-none/);
  });

  it("takes half a day when decimals are allowed, and stays whole for pieces otherwise", () => {
    render(<Harness make={(v, set) => <NumberStepper value={v} onChange={set} allowDecimal step={0.5} uom="days" />} />);
    typeInto(screen.getByRole("textbox"), "7.5");
    expect(screen.getByTestId("v").textContent).toBe("7.5");
  });
});

describe("SegmentedControl and ChoiceChips (controls look like controls)", () => {
  it("draws the chosen SegmentedControl option in solid primary blue and unchosen options as bordered card buttons", () => {
    render(
      <Harness
        make={(v, set) => (
          <SegmentedControl
            ariaLabel="Return source"
            value={v || "grn"}
            onChange={set}
            options={[
              { value: "grn", label: "From a goods receipt" },
              { value: "vendor", label: "By vendor, from stock" },
              { value: "scrap", label: "Scrap", disabled: true, hint: "No scrap stock at this location" },
            ]}
          />
        )}
      />,
    );
    const grn = screen.getByRole("radio", { name: "From a goods receipt" });
    const vendor = screen.getByRole("radio", { name: "By vendor, from stock" });
    const scrap = screen.getByRole("radio", { name: "Scrap" });

    expect(grn).toHaveAttribute("aria-checked", "true");
    expect(grn.className).toContain("bg-primary");
    expect(grn.className).toContain("text-primary-foreground");
    expect(grn.className).toContain("font-semibold");

    expect(vendor).toHaveAttribute("aria-checked", "false");
    expect(vendor.className).toContain("border");
    expect(vendor.className).toContain("border-input");
    expect(vendor.className).toContain("bg-card");
    expect(vendor.className).toContain("cursor-pointer");
    expect(vendor.className).not.toContain("bg-primary");

    expect(scrap).toBeDisabled();
    expect(scrap.className).toContain("cursor-not-allowed");
    expect(scrap).toHaveAttribute("title", "No scrap stock at this location");

    fireEvent.click(vendor);
    expect(screen.getByTestId("v").textContent).toBe("vendor");
    expect(vendor).toHaveAttribute("aria-checked", "true");
    expect(vendor.className).toContain("bg-primary");

    fireEvent.keyDown(vendor, { key: "ArrowRight" });
    expect(screen.getByTestId("v").textContent).toBe("grn");
  });

  it("keeps SegmentedControl options compact by default (no full-row stretch)", () => {
    render(
      <SegmentedControl
        ariaLabel="Copies"
        size="sm"
        value="1"
        onChange={() => {}}
        options={[
          { value: "1", label: "1 copy" },
          { value: "2", label: "2 copies" },
        ]}
      />,
    );
    const group = screen.getByRole("radiogroup", { name: "Copies" });
    expect(group.className.split(" ")).toContain("inline-flex");
    expect(group.className.split(" ")).not.toContain("w-full");
    const first = screen.getByRole("radio", { name: "1 copy" });
    expect(first.className).toContain("shrink-0");
    expect(first.className).not.toContain("flex-auto");
    expect(first.className).not.toContain("flex-1");
  });

  it("draws ChoiceChips with primary fill when chosen, visible border on unchosen, and disabled state with reason", () => {
    render(
      <Harness
        make={(v, set) => (
          <ChoiceChips
            ariaLabel="Decision"
            value={v || "approved"}
            onChange={(next) => set(String(next))}
            allowClear
            options={[
              { value: "approved", label: "Approve" },
              { value: "rejected", label: "Reject" },
              { value: "hold", label: "Hold", disabled: true },
            ]}
          />
        )}
      />,
    );
    const approve = screen.getByRole("radio", { name: "Approve" });
    const reject = screen.getByRole("radio", { name: "Reject" });
    const hold = screen.getByRole("radio", { name: "Hold" });

    expect(approve).toHaveAttribute("aria-checked", "true");
    expect(approve.className).toContain("bg-primary");
    expect(approve.className).toContain("font-semibold");

    expect(reject).toHaveAttribute("aria-checked", "false");
    expect(reject.className).toContain("border-input");
    expect(reject.className).toContain("bg-card");
    expect(reject.className).toContain("cursor-pointer");

    expect(hold).toBeDisabled();
    expect(hold.className).toContain("cursor-not-allowed");
    expect(hold).toHaveAttribute("title", "Unavailable");

    fireEvent.click(reject);
    expect(screen.getByTestId("v").textContent).toBe("rejected");
    fireEvent.click(reject);
    expect(screen.getByTestId("v").textContent).toBe("");
  });

  it("supports multiple ChoiceChips selection in option order", () => {
    let picked: string[] = ["a"];
    const { rerender } = render(
      <ChoiceChips
        ariaLabel="Tags"
        multiple
        value={picked}
        onChange={(v) => { picked = v as string[]; }}
        options={[
          { value: "a", label: "Alpha" },
          { value: "b", label: "Beta" },
        ]}
      />,
    );
    const beta = screen.getByRole("checkbox", { name: "Beta" });
    expect(beta).toHaveAttribute("aria-checked", "false");
    fireEvent.click(beta);
    expect(picked).toEqual(["a", "b"]);
    rerender(
      <ChoiceChips
        ariaLabel="Tags"
        multiple
        value={picked}
        onChange={(v) => { picked = v as string[]; }}
        options={[
          { value: "a", label: "Alpha" },
          { value: "b", label: "Beta" },
        ]}
      />,
    );
    expect(screen.getByRole("checkbox", { name: "Beta" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("checkbox", { name: "Beta" }).className).toContain("bg-primary");
  });

  it("never truncates SegmentedControl options, wraps rows with flex-wrap, and wraps extra-long labels inside the button", () => {
    const itemFormOptions = [
      { value: "fabric", label: "Fabric · metres", icon: Layers },
      { value: "uniform", label: "Uniform · pieces", icon: Shirt },
      { value: "cut_kit", label: "Cut kit · sets", icon: Scissors },
      { value: "accessory", label: "Accessory", icon: Sparkles },
      { value: "hostel", label: "Hostel essential — complete dormitory starter kit", icon: Package },
    ];
    for (const size of ["sm", "md", "lg"] as const) {
      const { container, unmount } = render(
        <SegmentedControl
          ariaLabel={`Item type ${size}`}
          size={size}
          value="fabric"
          onChange={() => {}}
          options={itemFormOptions}
        />,
      );
      const group = screen.getByRole("radiogroup", { name: `Item type ${size}` });
      expect(group.className).toContain("flex-wrap");
      expect(container.querySelectorAll(".truncate")).toHaveLength(0);

      const radios = screen.getAllByRole("radio");
      expect(radios).toHaveLength(5);
      for (const radio of radios) {
        expect(radio.className).toContain("shrink-0");
        expect(radio.className).toContain("max-w-full");
        expect(radio.className).toContain("whitespace-normal");
        expect(radio.className).toContain("text-center");
        expect(radio.className).toContain("leading-tight");
        expect(radio.className).toContain(size === "sm" ? "min-h-7" : size === "lg" ? "min-h-11" : "min-h-8");
      }
      unmount();
    }
  });

  it("allows ChoiceChips labels to wrap cleanly without fixed height or truncation", () => {
    const { container } = render(
      <ChoiceChips
        ariaLabel="Dispatch readiness"
        value="prep"
        onChange={() => {}}
        options={[
          { value: "prep", label: "Prepared (labelled / stitched / packed for dispatch)" },
          { value: "ready", label: "Ready" },
        ]}
      />,
    );
    expect(container.querySelectorAll(".truncate")).toHaveLength(0);
    const group = screen.getByRole("radiogroup", { name: "Dispatch readiness" });
    expect(group.className).toContain("flex-wrap");
    const longChip = screen.getByRole("radio", { name: "Prepared (labelled / stitched / packed for dispatch)" });
    expect(longChip.className).toContain("min-h-8");
    expect(longChip.className).toContain("max-w-full");
    expect(longChip.className).toContain("whitespace-normal");
  });
});
