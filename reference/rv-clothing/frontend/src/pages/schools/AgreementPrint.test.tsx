// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import AgreementPrint from "./AgreementPrint";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api/admin", () => ({ api: { get } }));
vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({ business: { name: "RV Clothing", address: "Karur", phone: "9999999999", gstin: "33ABCDE1234F1Z5" } }),
}));
vi.mock("@/hooks/useBusinessProfile", () => ({
  useBusinessProfile: () => null,
}));

describe("AgreementPrint", () => {
  it("renders school agreement details including per-size rates, renewal and signature lines", async () => {
    get.mockResolvedValue({
      data: {
        id: 14,
        agreement_no: "AGR-00014",
        school_id: 3,
        school_name: "St. Marys School",
        school_code: "SMS",
        party_id: 8,
        party_name: "St. Marys Trust",
        start_date: "2026-06-01",
        end_date: "2027-05-31",
        status: "active",
        state: "active",
        expected_strength: 1000,
        buffer_pct: 10,
        sets_per_student: 2,
        notes: "Annual uniform supply",
        terms: "Payment within 30 days",
        renewed_from_id: 10,
        renewed_from_no: "AGR-00010",
        renewed_to_id: null,
        renewed_to_no: null,
        rates_applied_at: null,
        days_left: 150,
        days_to_start: 0,
        lines_count: 2,
        est_value: 90000,
        lines_without_estimate: 0,
        version: 1,
        lines: [
          { id: 1, item_id: 5, size: "", rate: 400, est_qty: 100, price_rule_id: null, sku: "SH-W", item_name: "White Shirt", uom: "pc", item_type: "garment", base_rate: 420, rule_rate: null, rule_active: null, rule_from: null, rule_to: null },
          { id: 2, item_id: 5, size: "36", rate: 500, est_qty: 100, price_rule_id: null, sku: "SH-W", item_name: "White Shirt", uom: "pc", item_type: "garment", base_rate: 420, rule_rate: null, rule_active: null, rule_from: null, rule_to: null },
        ],
      },
    });

    render(
      <MemoryRouter initialEntries={["/print/school-agreements/14"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Routes>
          <Route path="/print/school-agreements/:id" element={<AgreementPrint />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findAllByText("St. Marys School")).toHaveLength(2); // the school box and the signature
    expect(screen.getByText("All sizes")).toBeTruthy();
    expect(screen.getByText("Size 36")).toBeTruthy();
    expect(screen.getByText("AGR-00010")).toBeTruthy();
    expect(screen.getByText("Payment within 30 days")).toBeTruthy();
    expect(screen.getByText("Annual uniform supply")).toBeTruthy();
    expect(screen.getByText("Authorised signatory (School)")).toBeTruthy();
  });
});
