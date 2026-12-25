import { formatDate } from "@/lib/format";

/** How a customer pays. The server uses the same three words: Money::METHODS. */
export const PAY_BY = [{ value: "cash", label: "Cash" }, { value: "gpay", label: "Google Pay" }, { value: "online", label: "Online" }];
export type PayBy = "cash" | "gpay" | "online";
export const payWord = (v: string) => PAY_BY.find((p) => p.value === v)?.label ?? (v || "—");

/** When a "Pay later" month is paid: the promised day, or with the next month when the plan ends. */
export const laterText = (m: { pay_on: string | null; pay_next: boolean }) => (m.pay_on ? `${m.pay_next ? "With next month, " : ""}${formatDate(m.pay_on)}` : "With next month");
