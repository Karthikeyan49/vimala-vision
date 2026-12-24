import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ChecklistFormPage from "./ChecklistFormPage";
import LeaveFormPage from "./LeaveFormPage";
import SalaryAdvanceFormPage from "./SalaryAdvanceFormPage";
import TasksPage from "./Tasks";
import WorkRequestFormPage from "./WorkRequestFormPage";

const { get, post, list } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), list: vi.fn() }));
vi.mock("@/lib/api/admin", () => ({
  api: { get, post, put: vi.fn(), delete: vi.fn() },
  listFetcher: (path: string, extra: Record<string, unknown> = {}) => (query: Record<string, unknown>) => list(path, { ...extra, ...query }),
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { user_id: 99, role: "manager" }, role: "manager", can: () => true }),
}));
vi.mock("./Payroll", () => ({
  AdvanceDialog: ({ onDone, onClose }: { onDone: (id: number) => void; onClose: () => void }) => <button onClick={() => { onDone(7); onClose(); }}>Save advance</button>,
}));

const Where = () => { const l = useLocation(); return <p data-testid="where">{l.pathname + l.search}</p>; };
const mount = (at: string, path: string, page: JSX.Element) => render(
  <MemoryRouter initialEntries={[at]}>
    <Where />
    <Routes><Route path={path} element={page} /><Route path="*" element={<p>List</p>} /></Routes>
  </MemoryRouter>,
);

beforeEach(() => {
  get.mockReset().mockResolvedValue({ data: [] });
  post.mockReset().mockResolvedValue({ data: { id: 5 }, message: "Saved" });
  list.mockReset().mockResolvedValue({ data: [], pagination: { page: 1, per_page: 25, total: 0, total_pages: 1 } });
});

describe("form pages leave after saving", () => {
  it("a new checklist goes back to the checklists, so a second click cannot save it twice", async () => {
    mount("/teams/checklists/new", "/teams/checklists/new", <ChecklistFormPage />);
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "Evening round" } });
    fireEvent.click(screen.getByRole("button", { name: /Mop the floor/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save checklist" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/teams/checklists?tab=templates"));
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("a new work request goes back to the requests", async () => {
    mount("/teams/tasks/requests/new", "/teams/tasks/requests/new", <WorkRequestFormPage />);
    fireEvent.change(screen.getByLabelText(/^What is needed/), { target: { value: "Navy suiting" } });
    fireEvent.click(screen.getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/teams/tasks?tab=requests"));
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("a new leave request opens the saved request", async () => {
    mount("/staff-app/leave/new", "/staff-app/leave/new", <LeaveFormPage />);
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: "Family function" } });
    fireEvent.click(screen.getByRole("button", { name: "Send for approval" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/staff-app/leave/5"));
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("a new salary advance opens the saved advance", async () => {
    mount("/teams/payroll/advances/new", "/teams/payroll/advances/new", <SalaryAdvanceFormPage />);
    fireEvent.click(screen.getByRole("button", { name: "Save advance" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/teams/payroll/advances/7"));
  });
});

describe("Tasks lists that start on everybody's records", () => {
  it.each([["tasks", "/tasks"], ["requests", "/work-requests"]])("asks the server for all on the %s tab", async (tab, path) => {
    mount(`/teams/tasks?tab=${tab}`, "/teams/tasks", <TasksPage />);
    await waitFor(() => expect(list).toHaveBeenCalledWith(path, expect.objectContaining({ view: "all", status: "open" })));
  });
});
