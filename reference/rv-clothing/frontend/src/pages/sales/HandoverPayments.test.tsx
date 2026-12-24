import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { HandoverPayments, handoverPayError, type HandoverPayRow } from "./HandoverPayments";

function Wrapper({ balance = 1000 }: { balance?: number }) {
  const [rows, setRows] = useState<HandoverPayRow[]>([{ method: "cash", amount: "1000", reference: "" }]);
  const [taken, setTaken] = useState("1000");
  return <HandoverPayments rows={rows} balance={balance} amountTaken={taken} onChange={setRows} onAmountTakenChange={setTaken} />;
}

it("splits a payment across modes and flags mismatches", () => {
  render(<Wrapper balance={1000} />);
  fireEvent.click(screen.getByRole("button", { name: /Add mode/i }));
  expect(screen.getByLabelText(/^Amount taken now/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Amount for mode 1"), { target: { value: "400" } });
  expect(screen.getByText(/Payment parts add up to/i)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Amount for mode 2"), { target: { value: "600" } });
  expect(screen.getByText(/Parts match/i)).toBeInTheDocument();
  expect(handoverPayError([{ method: "cash", amount: "400", reference: "" }, { method: "upi", amount: "600", reference: "U1" }], 1000, "1000")).toBeNull();
  expect(handoverPayError([{ method: "cash", amount: "400", reference: "" }, { method: "upi", amount: "500", reference: "U1" }], 1000, "1000")).not.toBeNull();
});
