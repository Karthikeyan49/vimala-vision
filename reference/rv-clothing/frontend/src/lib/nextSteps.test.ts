import { describe, expect, it } from "vitest";
import { completeDate, isoToText, looseDate, monthWeeks } from "./dateText";
import { dispatchNextStep, grnNextStep, poNextStep, reqNextStep, soNextStep, transferNextStep } from "./nextSteps";
import { skuFromName } from "@/pages/catalog/ItemForm";

const po = { status: "ordered", supplier_name: "Mills", location_name: "Karur Warehouse", expected_date: "2026-12-20", total: 1050, lines: [{ uom: "m", balance_qty: 60, still_due_qty: 60 }] };
const so = {
  status: "confirmed", customer_name: "Green Park", required_date: "2027-01-10", collect_location_id: null as number | null, collect_location_name: null as string | null, progress: { with: [] as string[] },
  lines: [{ uom: "pc", reserved_qty: 0, dispatched_qty: 0, short_qty: 10, free_now: 0 }],
  tracking: [{ fulfilment: "make", pending_qty: 10, reserved_qty: 0, po_qty: 0, wo_planned: 0, wo_good: 0 }],
};

describe("the next step of each document", () => {
  it("takes a purchase from draft to paid", () => {
    expect(poNextStep({ ...po, status: "draft" }, { toPay: 0 }).action).toBe("place");
    expect(poNextStep(po, { toPay: 0 })).toMatchObject({ action: "receive", title: "Receive 60 m at Karur Warehouse" });
    // Part of it is here: its bill comes before the rest of the goods.
    expect(poNextStep({ ...po, status: "part_received" }, { unbilledReceipt: "GRN-1", toPay: 0 })).toMatchObject({ action: "bill" });
    expect(poNextStep({ ...po, status: "received" }, { toPay: 1050 })).toMatchObject({ action: "pay", title: "Pay Mills ₹1,050.00" });
    expect(poNextStep({ ...po, status: "received" }, { toPay: 0 }).done).toBe(true);
  });
  it("puts checking and labels before the bill on a receipt", () => {
    const g = { status: "pending_qc", bills: [], billable_value: 500, lines: [{ qc_status: "pending" }], po_no: null };
    expect(grnNextStep(g, { labelsLeft: true }).action).toBe("qc");
    expect(grnNextStep({ ...g, status: "accepted", lines: [{ qc_status: "passed" }] }, { labelsLeft: true }).action).toBe("labels");
    expect(grnNextStep({ ...g, status: "accepted", lines: [{ qc_status: "passed" }] }, { labelsLeft: false }).action).toBe("bill");
    expect(grnNextStep({ ...g, status: "accepted", lines: [], bills: [{ id: 1, bill_no: "B1", total: 525, paid: 25 }] }, { labelsLeft: false }).title).toBe("Pay bill B1: ₹500.00");
  });
  it("orders what a request still lacks", () => {
    expect(reqNextStep({ status: "approved", lines: [{ pending_qty: 5, uom: "pc" }], pos: [] }).action).toBe("po");
    expect(reqNextStep({ status: "converted", lines: [{ pending_qty: 0, uom: "pc" }], pos: [{ po_no: "PO-1", status: "draft" }] }).action).toBe("open_po");
  });
  it("tells a sales order to reserve, make, send and collect, in that order", () => {
    expect(soNextStep({ ...so, lines: [{ ...so.lines[0], free_now: 4 }] }, 100)).toMatchObject({ action: "reserve", title: "Keep 4 pcs aside for this order" });
    expect(soNextStep(so, 100)).toMatchObject({ action: "make", title: "Make 10 pcs that are missing" });
    expect(soNextStep({ ...so, tracking: [{ ...so.tracking[0], fulfilment: "buy" }] }, 100).action).toBe("buy");
    // Already on a work card: nothing to press, only to wait.
    expect(soNextStep({ ...so, tracking: [{ ...so.tracking[0], wo_planned: 10 }], progress: { with: ["Unit 1"] } }, 100)).toMatchObject({ action: null, detail: "With Unit 1." });
    const ready = { ...so, status: "ready", lines: [{ uom: "pc", reserved_qty: 10, dispatched_qty: 0, short_qty: 0, free_now: 0 }] };
    expect(soNextStep(ready, 100).action).toBe("dispatch");
    expect(soNextStep({ ...ready, collect_location_id: 2, collect_location_name: "Karur Shop" }, 100).action).toBe("move_on");
    expect(soNextStep({ ...so, status: "dispatched" }, 700)).toMatchObject({ action: "pay", title: "Collect ₹700.00 from Green Park" });
    expect(soNextStep({ ...so, status: "delivered" }, 0).done).toBe(true);
    // Paid, but the missing pieces are packed again and still here.
    expect(soNextStep({ ...so, status: "delivered", dispatches: [{ dispatch_no: "DSP-2", status: "packed" }, { dispatch_no: "DSP-1", status: "delivered" }] }, 0)).toMatchObject({ action: "parcel", title: "Send the parcel DSP-2" });
  });
  it("sends, then receives a transfer; ships, then checks a parcel", () => {
    const t = { status: "requested", from_name: "Warehouse", to_name: "Shop", lines: [{ requested_qty: 20, dispatched_qty: 0, received_qty: 0, uom: "pc" }] };
    expect(transferNextStep(t)).toMatchObject({ action: "dispatch", title: "Send 20 pcs from Warehouse" });
    expect(transferNextStep({ ...t, status: "part_received", lines: [{ ...t.lines[0], dispatched_qty: 20, received_qty: 18 }] })).toMatchObject({ action: "receive", title: "Receive 2 pcs at Shop" });
    const d = { status: "packed", check_status: "not_checked", ship_to: null, customer_name: "A", school_name: null, so_no: "SO-1" };
    expect([d, { ...d, status: "in_transit" }, { ...d, status: "delivered" }, { ...d, status: "delivered", check_status: "short" }].map((x) => dispatchNextStep(x).action)).toEqual(["ship", "deliver", "check", "shortage"]);
    const settled = { ...d, status: "delivered", check_status: "resolved" };
    expect(dispatchNextStep(settled).done).toBe(true);
    expect(dispatchNextStep({ ...settled, replacements: [{ dispatch_no: "DSP-2", status: "packed" }] })).toMatchObject({ action: "replacement", title: "Send the missing pieces: DSP-2" });
    expect(dispatchNextStep({ ...settled, replacements: [{ dispatch_no: "DSP-2", status: "in_transit" }] }).action).toBe("replacement");
    expect(dispatchNextStep({ ...settled, replacements: [{ dispatch_no: "DSP-2", status: "delivered" }] }).done).toBe(true);
  });
});

describe("dates as people write them", () => {
  it("reads day first and refuses days that do not exist", () => {
    expect([completeDate("24/12/2026"), completeDate("24122026"), completeDate("2026-12-24"), completeDate("24.12"), completeDate("30.02.2026")]).toEqual(["2026-12-24", "2026-12-24", "2026-12-24", null, null]);
    expect(looseDate("5.1.27")).toBe("2027-01-05");
    expect(looseDate("2412")).toMatch(/^\d{4}-12-24$/);
    expect(isoToText("2026-12-24")).toBe("24-12-2026");
  });
  it("lays a month out from Monday", () => {
    const w = monthWeeks("2026-12");
    expect([w[0][0], w[0][1], w[w.length - 1][6]]).toEqual(["2026-11-30", "2026-12-01", "2027-01-03"]);
  });
});

it("makes an item code from its name", () => {
  expect(skuFromName("Vidya Vikas shirt, white")).toBe("VIDY-VIKA-SHIR-WHIT");
  expect(skuFromName("Bed 6x3")).toBe("BED-6X3");
});
