import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Field } from "@/components/raymond/Field";
import { RollLengths } from "./RollLengths";
import { parseRollLengths } from "./rollLengthHelpers";

describe("parseRollLengths", () => {
  it("expands repeat shorthands and mixed lists cleanly", () => {
    expect(parseRollLengths("20x50")).toHaveLength(20);
    expect(parseRollLengths("20 x 50")).toEqual(Array(20).fill(50));
    expect(parseRollLengths("3*48.5")).toEqual([48.5, 48.5, 48.5]);
    expect(parseRollLengths("2×52")).toEqual([52, 52]);
    expect(parseRollLengths("2x50, 48.5 51.5")).toEqual([50, 50, 48.5, 51.5]);
    expect(parseRollLengths("0 -5 20x abc")).toEqual([]);
  });
});

function Harness({ initial = [], expected }: { initial?: number[]; expected?: number }) {
  const [val, setVal] = useState<number[]>(initial);
  return <RollLengths value={val} onChange={setVal} expected={expected} />;
}

describe("RollLengths", () => {
  it("groups >6 identical contiguous rolls into one chip and removes the run on click", () => {
    render(<Harness expected={1000} />);
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "20 x 50" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(screen.getByText("20 × 50 m")).toBeInTheDocument();
    expect(screen.getByText(/20 rolls/)).toBeInTheDocument();
    expect(screen.getByTestId("roll-target-status")).toHaveTextContent("1,000 of 1,000 m listed · complete");

    fireEvent.click(screen.getByRole("button", { name: "Remove 20 rolls of 50 m" }));
    expect(screen.queryByText("20 × 50 m")).not.toBeInTheDocument();
  });

  it("shows individual chips up to 6 rolls, supports Backspace undo, and updates target tones", () => {
    const { rerender } = render(<RollLengths value={[50, 48.5]} onChange={() => {}} expected={100} />);
    expect(screen.getByText(/50 m/)).toBeInTheDocument();
    expect(screen.getByText(/48.5 m/)).toBeInTheDocument();
    const status = screen.getByTestId("roll-target-status");
    expect(status).toHaveTextContent("98.5 of 100 m listed · 1.5 m to go");
    expect(status).toHaveClass("text-warning");

    rerender(<RollLengths value={[50, 60]} onChange={() => {}} expected={100} />);
    expect(screen.getByTestId("roll-target-status")).toHaveTextContent("110 of 100 m listed · 10 m over");
    expect(screen.getByTestId("roll-target-status").className).toContain("destructive");
  });

  it("removes the last roll on Backspace when draft is empty", () => {
    render(<Harness initial={[50, 48.5]} />);
    const input = screen.getByRole("textbox");
    fireEvent.keyDown(input, { key: "Backspace" });
    expect(screen.getByText(/1 roll/)).toBeInTheDocument();
    expect(screen.queryByText(/48.5 m/)).not.toBeInTheDocument();
  });

  it("links to an enclosing Field label and expands to fit long placeholders", () => {
    render(
      <Field label="Rolls">
        <RollLengths value={[]} onChange={() => {}} placeholder="Type each roll's metres, or 14x50, then Enter" />
      </Field>,
    );
    const input = screen.getByLabelText("Rolls");
    expect(input).toHaveAttribute("placeholder", "Type each roll's metres, or 14x50, then Enter");
    expect(input.className).toContain("flex-1");
    expect(input.className).not.toContain("max-w-[14rem]");
  });
});
