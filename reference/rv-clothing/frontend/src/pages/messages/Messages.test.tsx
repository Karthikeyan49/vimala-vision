import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import Messages, { MessageDrawer } from "./Messages";

const { get, post, put } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock("@/lib/api/admin", () => ({
  api: { get, post, put },
  listFetcher: (path: string) => (query: unknown) => get(path, query),
}));

const event = (key: string, label: string, configurable = true, enabled = true) => ({
  event: key, label, description: "Event description", enabled, configurable, previewable: configurable,
  template: "Message template", wa_template_name: "", wa_language: "en", wa_params: "",
  placeholders: [], sample_vars: {},
});

const pending = {
  id: 31, event: "order_ready", event_label: "Order ready to collect", channel: "sms_http",
  to_phone: "919876543210", body: "Ready to collect", vars: {}, status: "uncertain", attempts: 1,
  provider_ref: null, error: "Gateway timed out", ref_type: "sales_order", ref_id: 14, location_id: null,
  location_name: null, created_at: "2026-11-21 09:00:00", sent_at: null, template_name: null,
};

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  put.mockReset();
});

it("uses the service event definitions for Setup, preview, and versioned saving", async () => {
  let version = 7;
  const events = {
    order_ready: event("order_ready", "Order ready to collect"),
    payment_received: event("payment_received", "Payment receipt", true, false),
    test: event("test", "Test message", false),
  };
  get.mockImplementation(async (path: string) => path === "/messages/jobs"
    ? { data: { jobs: [{ key: "nightly", label: "Nightly operations", scheduler: null, manual: null, missed: true }], queue: { pending: 0, oldest_seconds: null }, daily_alerts: [], can_run_nightly: true } }
    : { data: { provider: "log", version, events } });
  put.mockImplementation(async () => { version++; return { data: { version, events } }; });
  post.mockResolvedValue({ data: { to_phone: "919876543210", body: "Preview ready", request: { method: "NONE", url: "", headers: {}, json: null } } });

  render(<MemoryRouter initialEntries={["/settings/messages?tab=setup"]}><Messages /></MemoryRouter>);
  expect(await screen.findByRole("switch", { name: /^Order ready to collect/ })).toHaveAttribute("aria-checked", "true");
  expect(screen.getByRole("switch", { name: /^Payment receipt/ })).toHaveAttribute("aria-checked", "false");
  expect(screen.queryByRole("switch", { name: /^Test message/ })).not.toBeInTheDocument();
  expect(screen.getByText("It did not run on time")).toBeInTheDocument();
  await waitFor(() => expect(post).toHaveBeenCalledWith("/messages/preview", expect.objectContaining({ event: "order_ready" })));
  fireEvent.click(screen.getByRole("switch", { name: /^Payment receipt/ }));
  fireEvent.click(screen.getByRole("button", { name: "Save message settings" }));
  await waitFor(() => expect(put).toHaveBeenCalledWith("/messages/settings", expect.objectContaining({
    version: 7,
    events: expect.objectContaining({ payment_received: expect.objectContaining({ enabled: true }) }),
  })));
  expect(put.mock.calls[0][1].events).not.toHaveProperty("test");
});

it("shows uncertain deliveries in Outbox and offers review on the message detail", async () => {
  get.mockResolvedValue({
    data: [pending],
    pagination: { page: 1, per_page: 25, total: 1, total_pages: 1 },
    summary: { counts: { all: 1, queued: 0, sent: 0, failed: 0, skipped: 0, uncertain: 1 }, events: { order_ready: "Order ready to collect" } },
  });
  const view = render(<MemoryRouter initialEntries={["/settings/messages"]}><Messages /></MemoryRouter>);
  const row = await screen.findByRole("row", { name: /Order ready to collect/ });
  expect(within(row).getByText("Needs provider review")).toBeInTheDocument();
  expect(within(row).queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  view.unmount();
  render(<MemoryRouter><MessageDrawer id={31} onClose={() => {}} /></MemoryRouter>);
  expect(await screen.findByRole("button", { name: "Confirm not accepted" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Confirm accepted" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Retry now" })).not.toBeInTheDocument();
});
