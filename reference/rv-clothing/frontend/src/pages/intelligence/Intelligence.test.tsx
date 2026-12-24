import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AiChatPage from "@/pages/intelligence/AiChatPage";
import AiInsightsPage from "@/pages/intelligence/AiInsightsPage";
import AiSettingsPage from "@/pages/intelligence/AiSettingsPage";
import { AiAssistant } from "@/components/AiAssistant";
import { AI_CHAT_KEY_PREFIX, aiChatKey, aiChatScopeKey, clearAllAiChats, loadAiChat, saveAiChat } from "@/lib/aiChatStorage";
import { fmtValue } from "@/lib/intelligence";

/** PB4: per-person chat history, markdown in the slide-over, structured insight fields and the plain-mode switch. */

const auth = vi.hoisted(() => ({ userId: 1, role: "owner", allLocations: true, locationIds: [] as number[], perms: ["ai.use", "ai.manage", "reports.view"] as string[] }));
const calls = vi.hoisted(() => ({ get: [] as string[], post: [] as { url: string; body: unknown }[] }));
const replies = vi.hoisted(() => ({ get: {} as Record<string, unknown>, post: {} as Record<string, unknown> }));

// Stable references, like the real context: a fresh `can` on every render would make the pages reload in a loop.
const authValue = vi.hoisted(() => {
  const can = (p: string) => auth.perms.includes(p);
  return () => ({
    user: {
      user_id: auth.userId,
      role: auth.role,
      all_locations: auth.allLocations,
      locations: auth.locationIds.map((id) => ({ id })),
      permissions: auth.perms,
    },
    can,
  });
});
vi.mock("@/contexts/AuthContext", () => ({ useAuth: authValue }));
vi.mock("@/lib/api/admin", () => ({
  api: {
    get: async (url: string) => { calls.get.push(url); return { data: replies.get[url], message: "" }; },
    post: async (url: string, body: unknown) => { calls.post.push({ url, body }); return { data: replies.post[url], message: "ok" }; },
  },
}));
vi.mock("@/components/erp/Screen", () => ({
  Screen: ({ title, children, actions }: { title: string; children: React.ReactNode; actions?: React.ReactNode }) => <div><h1>{title}</h1>{actions}{children}</div>,
}));

const noKeys = { ai: false, offline: false, keys: 0, server_keys: [], can_manage: true, tools: [], areas: [], quick: [] };

beforeEach(() => {
  localStorage.clear();
  auth.userId = 1;
  auth.role = "owner";
  auth.allLocations = true;
  auth.locationIds = [];
  auth.perms = ["ai.use", "ai.manage", "reports.view"];
  calls.get = []; calls.post = [];
  replies.get = { "/intelligence/status": noKeys, "/ai/suggestions": [] };
  replies.post = {};
  Element.prototype.scrollIntoView = vi.fn();
});

const turn = (text: string) => [{ role: "user", text, at: "2026-11-22T10:00:00.000Z" }];

describe("AI Chat history belongs to one signed-in person", () => {
  it("keeps one transcript per user and never reads the old shared one", () => {
    saveAiChat(1, turn("one's question") as never);
    saveAiChat(2, turn("two's question") as never);
    localStorage.setItem(AI_CHAT_KEY_PREFIX, JSON.stringify(turn("the old shared transcript")));
    expect(loadAiChat(1)).toHaveLength(1);
    expect(JSON.stringify(loadAiChat(1))).toContain("one's question");
    expect(JSON.stringify(loadAiChat(2))).toContain("two's question");
    expect(JSON.stringify(loadAiChat(3))).not.toContain("question");
    expect(aiChatKey(5)).toBe("rv_ai_chat_v1_5");
  });

  it("clears every transcript on this browser at sign-out", () => {
    saveAiChat(1, turn("a") as never);
    saveAiChat(2, turn("b") as never);
    localStorage.setItem(AI_CHAT_KEY_PREFIX, "[]");
    localStorage.setItem("something_else", "keep");
    clearAllAiChats();
    expect(localStorage.getItem(aiChatKey(1))).toBeNull();
    expect(localStorage.getItem(aiChatKey(2))).toBeNull();
    expect(localStorage.getItem(AI_CHAT_KEY_PREFIX)).toBeNull();
    expect(localStorage.getItem("something_else")).toBe("keep");
  });

  it("shows only the signed-in person's own earlier questions", async () => {
    saveAiChat(1, turn("my own payroll question") as never);
    saveAiChat(2, turn("somebody else's salary question") as never);
    localStorage.setItem(AI_CHAT_KEY_PREFIX, JSON.stringify(turn("a leftover from the shared key")));
    const { unmount } = render(<MemoryRouter><AiChatPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText("my own payroll question")).toBeTruthy());
    expect(screen.queryByText("somebody else's salary question")).toBeNull();
    expect(screen.queryByText("a leftover from the shared key")).toBeNull();
    unmount();
    auth.userId = 2;
    render(<MemoryRouter><AiChatPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText("somebody else's salary question")).toBeTruthy());
    expect(screen.queryByText("my own payroll question")).toBeNull();
  });
});

describe("The slide-over assistant words answers properly", () => {
  it("draws markdown through AiMark, not as raw ** marks", async () => {
    replies.post["/intelligence/chat"] = { text: "Overdue work is **12 work cards** this week.", source: "plain", cards: [], links: [] };
    render(<MemoryRouter><AiAssistant open onOpenChange={() => {}} /></MemoryRouter>);
    const box = await screen.findByLabelText("Ask a question");
    fireEvent.change(box, { target: { value: "what is late?" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    await waitFor(() => expect(screen.getByText("12 work cards")).toBeTruthy());
    expect(document.body.textContent).not.toContain("**");
  });
});

describe("Insights show the structured advice the AI writes", () => {
  it("opens an item with its outcome, timeline, impact and how-to-improve fields", async () => {
    auth.perms = ["reports.view"]; // no ai.use: the page and its API are reachable on reports.view alone
    const item = {
      title: "Collect Rs 4,775 from two schools",
      detail: "Two schools have not paid.",
      mitigation: { steps: ["Call the schools"], expected_outcome: "Cash comes in before month end", timeline: "This week", impact_if_ignored: "Salaries wait" },
      improvement: { suggestions: ["Send reminders"], performance_impact: { if_we_do: "Remind on day 5", then_improves: "Collections", by_percentage: "10%" }, before_after: { before: "30 days", after: "20 days" } },
      metric: { current_value: "30 days", target_value: "20 days", how_to_improve: ["Phone every Monday"], projected_impact: { metric_becomes: "20 days" } },
    };
    replies.get["/intelligence/insights"] = {
      ai: false, areas: [{ key: "money", label: "Money", description: "", allowed: true }], signals: [], snapshot: null,
      saved: { money: { area: "money", headline: "Money is tight", criticalIssues: [item], recommendations: [], improvements: [], performanceMetrics: [] } },
    };
    render(<MemoryRouter><AiInsightsPage /></MemoryRouter>);
    fireEvent.click(await screen.findByText("Collect Rs 4,775 from two schools"));
    await waitFor(() => expect(screen.getByText("Cash comes in before month end")).toBeTruthy());
    for (const text of ["This week", "Salaries wait", "Remind on day 5", "Collections", "10%", "30 days", "20 days", "Phone every Monday"]) {
      expect(screen.getAllByText(text).length).toBeGreaterThan(0);
    }
  });
});

describe("AI Settings plain-mode switch", () => {
  it("switches plain mode on without touching the saved keys", async () => {
    replies.get["/intelligence/ai-settings"] = { providers: [], server_keys: [], ai: true, offline: false };
    replies.post["/intelligence/ai-settings/offline"] = { providers: [], server_keys: [], ai: false, offline: true };
    render(<MemoryRouter><AiSettingsPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: /switch to plain mode/i }));
    await waitFor(() => expect(screen.getByRole("button", { name: /use the ai again/i })).toBeTruthy());
    expect(calls.post).toEqual([{ url: "/intelligence/ai-settings/offline", body: { offline: true } }]);
    expect(screen.getByText(/saved keys are kept but not used/i)).toBeTruthy();
  });
});

describe("QA2 Intelligence fixes (D13, D14, D15)", () => {
  it("QA2-D13: hides Ask AI Chat on Insights when login has reports.view without ai.use", async () => {
    auth.perms = ["reports.view"];
    auth.role = "auditor";
    replies.get["/intelligence/insights"] = { ai: false, areas: [], saved: {}, signals: [], snapshot: null };

    render(<MemoryRouter><AiInsightsPage /></MemoryRouter>);

    await waitFor(() => expect(screen.getByText("Insights")).toBeTruthy());
    expect(screen.queryByRole("button", { name: /Ask AI Chat/i })).toBeNull();
  });

  it("QA2-D14: formats days column with day units rather than pc/pcs", () => {
    expect(fmtValue(1, "days")).toBe("1 d");
    expect(fmtValue(3, "days")).toBe("3 d");
  });

  it("QA2-D15: isolates AI Chat history when user location scope narrows", () => {
    const broadUser = { user_id: 5, role: "supervisor", all_locations: true, locations: [], permissions: ["ai.use"] };
    const narrowUser = { user_id: 5, role: "supervisor", all_locations: false, locations: [{ id: 2 }], permissions: ["ai.use"] };
    saveAiChat(5, turn("All-location revenue summary") as never);

    auth.userId = 5;
    auth.role = "supervisor";
    auth.allLocations = true;
    auth.locationIds = [];
    auth.perms = ["ai.use"];

    const { rerender } = render(<MemoryRouter><AiChatPage /></MemoryRouter>);
    expect(screen.getByText("All-location revenue summary")).toBeTruthy();

    auth.allLocations = false;
    auth.locationIds = [2];
    expect(aiChatScopeKey(narrowUser)).not.toBe(aiChatScopeKey(broadUser));
    rerender(<MemoryRouter><AiChatPage /></MemoryRouter>);
    expect(screen.queryByText("All-location revenue summary")).toBeNull();
    expect(loadAiChat(5)).toEqual([]);
  });
});
