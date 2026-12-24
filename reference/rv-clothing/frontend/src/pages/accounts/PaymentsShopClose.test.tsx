import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import Payments from "./Payments";

const asked: string[] = [];
let rights: string[] = [];
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { user_id: 8, name: "Store" }, role: "store_manager", can: (p: string | string[]) => [p].flat().some((x) => rights.includes(x)) }) }));
vi.mock("@/contexts/ReferenceDataContext", () => ({ useReference: () => ({ locations: [], stockLocations: [], shops: [], refresh: vi.fn() }) }));
vi.mock("@/lib/api/admin", async (original) => {
  const empty = async () => ({ success: true, message: "", data: [], pagination: { page: 1, per_page: 25, total: 0, total_pages: 1 } });
  return { ...(await original<object>()), api: { get: empty, post: empty }, listFetcher: (path: string) => { return async () => { asked.push(path); return empty(); }; } };
});

const open = () => render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><Payments /></MemoryRouter>);

it("does not ask for the money lists when the person may only close the shop day", async () => {
  rights = ["settlements.close"];
  open();
  expect(await screen.findByText("Shop day close")).toBeInTheDocument();
  expect(asked).not.toContain("/payments");
  expect(asked).not.toContain("/outstanding");
});

it("still asks for them for the accountant", async () => {
  rights = ["accounts.view", "settlements.close"];
  open();
  await vi.waitFor(() => expect(asked).toEqual(expect.arrayContaining(["/payments", "/outstanding"])));
});
