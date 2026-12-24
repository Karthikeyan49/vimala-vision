import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ClassMeasurements } from "./ClassMeasurements";

const postMock = vi.fn(async () => ({
  data: { saved: [{ row_index: 0, customer_id: 2, name: "Bala", id: 50, record_no: "MEA-00050", status: "draft" }], failed: [{ row_index: 1, customer_id: 1, name: "Asha", message: "Choose the final size" }], saved_count: 1, failed_count: 1 },
  message: "Saved 1 of 2 students. Fix: Asha (Choose the final size)",
}));

const sheet = {
  school: { id: 3, name: "Green Park", season: "2026-27" },
  season: "2026-27",
  classes: ["2"],
  sections: ["A"],
  garments: [{ item_id: 10, name: "Shirt", sku: "SH", category: "Shirt", wearer: "unisex" }],
  garment: { item_id: 10, name: "Shirt", sku: "SH", sizes: [{ id: 101, size: "28" }, { id: 102, size: "30" }], patterns: [], fields: [{ code: "chest", label: "Chest" }, { code: "length", label: "Length" }] },
  students: [
    { id: 1, student_code: "ST-1", name: "Asha", class_name: "2 A", class_label: "2", section: "A", gender: "female", phone: null, pattern_id: null, last: { id: 5, record_no: "MEA-00005", status: "approved", season: "2026-27", pattern_id: null, trial_variant_id: 101, final_variant_id: 101, trial_size: "28", final_size: "28", fit_type: "custom", qty: 1, measurements: { chest: 28, length: 20 }, instructions: null, measured_on: "2026-12-01" } },
    { id: 2, student_code: "ST-2", name: "Bala", class_name: "2 A", class_label: "2", section: "A", gender: "male", phone: null, pattern_id: null, last: null },
  ],
};

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ can: () => true }) }));
vi.mock("@/contexts/ReferenceDataContext", () => ({ useReference: () => ({ schools: [{ id: 3, name: "Green Park", is_active: true }] }) }));
vi.mock("@/hooks/useRecord", () => ({ useFetch: (path: string | null) => ({ data: path ? sheet : null, loading: false, error: null, reload: vi.fn() }) }));
vi.mock("@/lib/api/admin", () => ({ api: { post: (...args: unknown[]) => postMock(...(args as [])) } }));

it("preloads last values, advances focus on Enter, and shows failed row without losing good ones", async () => {
  render(<ClassMeasurements initialSchoolId={3} />);
  fireEvent.click(screen.getByLabelText("Garment"));
  fireEvent.click(await screen.findByRole("option", { name: "Shirt" }));
  const ashaChest = await screen.findByLabelText("Chest for Asha");
  expect(ashaChest).toHaveValue("28");

  ashaChest.focus();
  fireEvent.keyDown(ashaChest, { key: "Enter" });
  expect(screen.getByLabelText("Length for Asha")).toHaveFocus();

  fireEvent.change(screen.getByLabelText("Chest for Bala"), { target: { value: "30" } });
  fireEvent.change(ashaChest, { target: { value: "29" } });
  fireEvent.click(screen.getByRole("button", { name: /Save all \(2\)/ }));

  await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
  expect(await screen.findByText("Saved")).toBeInTheDocument();
  expect(screen.getByText("Choose the final size")).toBeInTheDocument();
});

it("keeps edits safe: the class choices wait, and a retry after a lost answer uses the same key", async () => {
  postMock.mockClear();
  postMock.mockRejectedValueOnce(new Error("Network error"));
  render(<ClassMeasurements initialSchoolId={3} />);
  fireEvent.click(screen.getByLabelText("Garment"));
  fireEvent.click(await screen.findByRole("option", { name: "Shirt" }));
  fireEvent.change(await screen.findByLabelText("Chest for Bala"), { target: { value: "30" } });
  expect(screen.getByLabelText("Class")).toBeDisabled();
  expect(screen.getByLabelText("Garment")).toBeDisabled();

  fireEvent.click(screen.getByRole("button", { name: /Save all \(1\)/ }));
  await waitFor(() => expect(screen.getByRole("button", { name: /Save all \(1\)/ })).toBeEnabled());
  expect(screen.getByLabelText("Chest for Bala")).toHaveValue("30");
  fireEvent.click(screen.getByRole("button", { name: /Save all \(1\)/ }));
  await waitFor(() => expect(postMock).toHaveBeenCalledTimes(2));
  const keys = (postMock.mock.calls as unknown as [string, unknown, { idempotencyKey: string }][]).map((c) => c[2].idempotencyKey);
  expect(keys[0]).toBe(keys[1]);
});

it("undoes edits back to what was loaded", async () => {
  render(<ClassMeasurements initialSchoolId={3} />);
  fireEvent.click(screen.getByLabelText("Garment"));
  fireEvent.click(await screen.findByRole("option", { name: "Shirt" }));
  fireEvent.change(await screen.findByLabelText("Chest for Asha"), { target: { value: "35" } });
  fireEvent.click(screen.getByRole("button", { name: "Undo edits" }));
  expect(screen.getByLabelText("Chest for Asha")).toHaveValue("28");
  expect(screen.getByLabelText("Class")).toBeEnabled();
});
