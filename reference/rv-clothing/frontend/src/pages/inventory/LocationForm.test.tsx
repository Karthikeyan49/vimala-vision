import { useState, type ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { blankLocation, LocationForm } from "./Locations";

const postMock = vi.fn();
const putMock = vi.fn();
const refreshMock = vi.fn();

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ can: () => true, user: { user_id: 1, role: "owner", all_locations: true } }),
}));
vi.mock("@/contexts/ReferenceDataContext", () => ({
  useReference: () => ({ stockLocations: [], locations: [], refresh: refreshMock }),
}));
vi.mock("@/hooks/useRecord", () => ({
  useRecord: () => ({ data: null, loading: false, error: null }),
  useFetch: () => ({ data: [], loading: false, error: null, reload: vi.fn() }),
}));
vi.mock("@/hooks/useServerList", () => ({ useServerList: () => ({ rows: [], filters: {} }) }));
vi.mock("@/hooks/useOpenRedirect", () => ({ useOpenRedirect: () => undefined }));
vi.mock("@/components/erp/Pickers", () => {
  const Picker = () => <span data-testid="picker" />;
  return { LocationSelect: Picker, PartyPicker: Picker, SchoolSelect: Picker };
});
vi.mock("@/components/erp/FormDialog", () => ({
  FormDialog: ({
    title,
    children,
    submitLabel,
    onSubmit,
  }: {
    title: ReactNode;
    children: ReactNode;
    submitLabel?: string;
    onSubmit: () => Promise<unknown>;
  }) => (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit();
      }}
    >
      <h1>{title}</h1>
      {children}
      <button type="submit">{submitLabel ?? "Save"}</button>
    </form>
  ),
}));
vi.mock("@/lib/api/admin", () => ({
  api: {
    post: (...args: unknown[]) => postMock(...args),
    put: (...args: unknown[]) => putMock(...args),
  },
  listFetcher: () => vi.fn(),
}));

function Harness({ initial }: { initial: Record<string, any> }) {
  const [form, setForm] = useState<Record<string, any> | null>(initial);
  if (!form) return null;
  return <LocationForm form={form} setForm={setForm} onDone={vi.fn()} />;
}

describe("LocationForm unit capacity fields", () => {
  beforeEach(() => {
    postMock.mockReset();
    putMock.mockReset();
    refreshMock.mockReset();
    postMock.mockResolvedValue({ data: { id: 99 }, message: "Location created" });
    putMock.mockResolvedValue({ data: { id: 12 }, message: "Location saved" });
    refreshMock.mockResolvedValue(undefined);
  });

  it("shows capacity fields with help text only when type is unit and submits them", async () => {
    render(<Harness initial={{ ...blankLocation(), code: "NMK-U3", name: "Namakkal Unit 3", type: "warehouse" }} />);

    expect(screen.queryByLabelText(/Daily capacity \(pcs\)/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Working days per week/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("combobox", { name: /^Type/i }));
    fireEvent.click(screen.getByRole("option", { name: "Production / job-work unit" }));

    const capInput = screen.getByLabelText(/Daily capacity \(pcs\)/i);
    const wdInput = screen.getByLabelText(/Working days per week/i);
    expect(capInput).toBeInTheDocument();
    expect(wdInput).toHaveValue("6");
    expect(screen.getByText("Pieces this unit finishes in a normal working day — used for delivery dates")).toBeInTheDocument();

    fireEvent.change(capInput, { target: { value: "250" } });
    fireEvent.change(wdInput, { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Add location" }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postMock).toHaveBeenCalledWith(
      "/locations",
      expect.objectContaining({
        type: "unit",
        daily_capacity_pcs: 250,
        working_days_per_week: 5,
      }),
    );
  });

  it("submits null daily_capacity_pcs when left blank on a unit", async () => {
    render(<Harness initial={{ ...blankLocation(), id: 12, code: "NMK-U1", name: "Namakkal Unit 1", type: "unit", daily_capacity_pcs: "", working_days_per_week: 6 }} />);

    fireEvent.click(screen.getByRole("button", { name: "Save location" }));
    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1));
    expect(putMock).toHaveBeenCalledWith(
      "/locations/12",
      expect.objectContaining({
        type: "unit",
        daily_capacity_pcs: null,
        working_days_per_week: 6,
      }),
    );
  });
});
