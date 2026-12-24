import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ReceiptPricingHeader } from "./ReceiveDialog";
import { FieldGroup } from "@/components/forms";

afterEach(cleanup);

const nothing = () => {};
function Pricing({ enabled, marginPct = "", errors }: { enabled: boolean; marginPct?: string; errors?: Record<string, string> }) {
  return (
    <ReceiptPricingHeader
      marginPct={marginPct} onMarginChange={nothing} wholesaleMarginPct="" onWholesaleMarginChange={nothing}
      sizeStepPct="" onSizeStepChange={nothing} seasonFrom="" seasonTo="" onSeasonRangeChange={nothing}
      seasonDiscountPct="" onSeasonDiscountChange={nothing} enabled={enabled} onEnabledChange={nothing} errors={errors}
    />
  );
}
const heading = (name: RegExp) => screen.getByRole("button", { name });
const body = (button: HTMLElement) => document.getElementById(button.getAttribute("aria-controls")!)!;

describe("Receiving form: pricing and transport sections open on demand", () => {
  it("starts closed, opens and closes from the heading, and keeps what was typed", () => {
    render(
      <FieldGroup title="Extra details" collapsible>
        <input aria-label="Note" />
      </FieldGroup>,
    );
    const button = heading(/Extra details/);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("type")).toBe("button");
    expect(body(button).hidden).toBe(true);

    fireEvent.click(button);
    expect(body(button).hidden).toBe(false);
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "kept" } });
    fireEvent.click(button);
    expect(body(button).hidden).toBe(true);
    expect((screen.getByLabelText("Note") as HTMLInputElement).value).toBe("kept");
  });

  it("says on the closed heading whether posting will change selling prices", () => {
    const { rerender } = render(<Pricing enabled marginPct="40" />);
    const button = heading(/Counter & wholesale pricing/);
    expect(button.textContent).toContain("Selling prices WILL be updated from this receipt");
    expect(button.textContent).toContain("margin 40%");
    rerender(<Pricing enabled={false} />);
    expect(button.textContent).toContain("Selling prices will not be changed");
  });

  it("opens by itself when the server refuses one of its fields", () => {
    const { rerender } = render(<Pricing enabled={false} />);
    const button = heading(/Counter & wholesale pricing/);
    expect(body(button).hidden).toBe(true);
    rerender(<Pricing enabled={false} errors={{ season_to: "Season discount end date cannot be before start date" }} />);
    expect(body(button).hidden).toBe(false);
    expect(screen.getByText("Season discount end date cannot be before start date")).toBeTruthy();
  });

  it("expands a closed section and shows an error when an invalid control fails native form validation (QA1-D2)", () => {
    render(
      <form data-testid="receipt-form">
        <ReceiptPricingHeader
          marginPct="" onMarginChange={nothing} wholesaleMarginPct="" onWholesaleMarginChange={nothing}
          sizeStepPct="" onSizeStepChange={nothing} seasonFrom="2026-12-20" seasonTo="2026-12-10" onSeasonRangeChange={nothing}
          seasonDiscountPct="15" onSeasonDiscountChange={nothing} enabled onEnabledChange={nothing}
        />
      </form>,
    );
    const button = heading(/Counter & wholesale pricing/);
    expect(body(button).hidden).toBe(true);

    // Native constraint validation fires `invalid` on the hidden From/To date input.
    const fromInput = screen.getByLabelText("From");
    fireEvent.invalid(fromInput);
    expect(body(button).hidden).toBe(false);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Season discount end date cannot be before start date")).toBeTruthy();
  });
});
