/** How a customer pays. The server uses the same three words: Money::METHODS. */
export const PAY_BY = [{ value: "cash", label: "Cash" }, { value: "gpay", label: "Google Pay" }, { value: "online", label: "Online" }];
export type PayBy = "cash" | "gpay" | "online";
export const payWord = (v: string) => PAY_BY.find((p) => p.value === v)?.label ?? (v || "—");
