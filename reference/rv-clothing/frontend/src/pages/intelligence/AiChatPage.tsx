import { useCallback, useEffect, useRef, useState } from "react";
import { useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { useNavigate } from "react-router-dom";
import {
  ArrowUpRight,
  Bot,
  Loader2,
  Maximize2,
  Minimize2,
  Send,
  Settings2,
  Sparkles,
  Trash2,
  User as UserIcon,
} from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { Panel } from "@/components/erp/Panel";
import { NoAccess } from "@/components/NoAccess";
import { AiMark } from "@/components/intelligence/AiMark";
import { DashboardReply, DataCardView } from "@/components/intelligence/DataCardView";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { api } from "@/lib/api/admin";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { formatTime } from "@/lib/format";
import { type ChatMessage, type ChatReply, type QuickGroup, type QuickItem, type StatusResponse } from "@/lib/intelligence";
import { aiChatScopeKey, clearAiChat, loadScopedAiChat, saveAiChat } from "@/lib/aiChatStorage";

const DEFAULT_STARTERS: QuickItem[] = [
  { label: "Business dashboard", tool: "dashboard" },
  { label: "Sales today and this month", tool: "business_overview", args: { period: "this_month" } },
  { label: "What is low in stock?", tool: "stock_alerts" },
  { label: "Fabric position (metres and rolls)", tool: "fabric_position" },
  { label: "Cutting and waste this month", tool: "cutting_summary", args: { period: "this_month" } },
  { label: "Work cards in hand and late ones", tool: "job_cards" },
  { label: "How do I make a bill at the POS counter?" },
  { label: "How do I create a work card and issue fabric or cut pieces to a unit?" },
];

/** One transcript per signed-in person & access scope: the page starts fresh for a different login or narrowed location/role, so prior broader answers never persist. */
export default function AiChatPage() {
  const { user } = useAuth();
  const scopeKey = aiChatScopeKey(user);
  return <AiChat key={scopeKey} userId={user?.user_id} scopeKey={scopeKey} />;
}

function AiChat({ userId, scopeKey }: { userId: number | undefined; scopeKey: string }) {
  const { user, can } = useAuth();
  const navigate = useNavigate();
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>(() => loadScopedAiChat(userId, scopeKey));
  const [input, setInput] = useState("");
  useUnsavedChanges(!!input, "ai-chat-prompt", () => setInput(""));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const loadStatus = useCallback(async () => {
    try {
      const r = await api.get<StatusResponse>("/intelligence/status");
      setStatus(r.data);
    } catch {
      // Status is optional; chat still works
    }
  }, []);

  useEffect(() => {
    if (can("ai.use")) void loadStatus();
  }, [can, loadStatus]);

  useEffect(() => {
    saveAiChat(userId, messages);
  }, [messages, userId]);

  useEffect(() => {
    // An empty chat stays at its greeting.
    if (messages.length || sending) endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, sending]);

  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);

  if (!can("ai.use")) return <NoAccess />;

  const ask = async (question: string, tool?: string, args?: Record<string, unknown>) => {
    const text = question.trim();
    if ((!text && !tool) || sending) return;
    setError("");
    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      text: text || tool || "Question",
      at: new Date().toISOString(),
    };
    const history = messages.slice(-6).map((m) => ({ role: m.role, text: m.text }));
    setMessages((prev) => [...prev, userMsg]);
    setInput("");
    setSending(true);
    try {
      const res = await api.post<ChatReply>("/intelligence/chat", {
        message: text,
        history,
        ...(tool ? { tool, args: args || {} } : {}),
      });
      const r = res.data;
      const reply: ChatMessage = {
        id: `a-${Date.now()}`,
        role: "assistant",
        text: r.text,
        cards: r.cards || [],
        followups: r.followups || [],
        links: r.links || [],
        plain: r.plain,
        note: r.note,
        layout: r.layout,
        view: r.view,
        table: r.table,
        at: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, reply]);
    } catch (e) {
      setError(errorMessage(e, "Could not answer that question right now"));
    } finally {
      setSending(false);
      inputRef.current?.focus();
    }
  };

  const clearChat = async () => {
    if (
      !(await confirmAction({
        title: "Clear chat conversation?",
        body: "All messages in this chat will be removed.",
        confirmLabel: "Clear",
        destructive: true,
      }))
    ) {
      return;
    }
    setMessages([]);
    setError("");
    clearAiChat(userId);
  };

  const quickGroups: QuickGroup[] = status?.quick?.length
    ? status.quick
    : [{ group: "Try asking", items: DEFAULT_STARTERS }];

  const starters: QuickItem[] = status?.quick?.length
    ? status.quick.flatMap((g) => g.items.slice(0, 2)).slice(0, 8)
    : DEFAULT_STARTERS;

  const chatBody = (
    <div
      className={
        expanded
          ? "fixed inset-0 z-50 flex flex-col bg-background p-3 sm:p-5"
          : "grid gap-4 lg:grid-cols-[260px_minmax(0,1fr)]"
      }
    >
      {!expanded && (
        <Panel
          title="Quick questions"
          icon={Sparkles}
          className="hidden lg:flex lg:flex-col lg:max-h-[calc(100vh-180px)] [&>[data-panel-body]]:min-h-0 [&>[data-panel-body]]:flex-1 [&>[data-panel-body]]:overflow-y-auto"
          action={
            status && (
              <StatusBadge
                value={status.ai ? "active" : "inactive"}
                label={status.ai ? "AI ready" : "Plain mode"}
                className="text-xs"
              />
            )
          }
        >
          {quickGroups.map((g) => (
            <div key={g.group} className="space-y-1.5">
              <div className="text-xs font-semibold text-muted-foreground">{g.group}</div>
              <div className="space-y-1">
                {g.items.map((it) => (
                  <button
                    key={it.label}
                    type="button"
                    disabled={sending}
                    onClick={() => void ask(it.label, it.tool, it.args)}
                    className="w-full cursor-pointer rounded-md border border-input bg-card px-2.5 py-1.5 text-left text-xs transition-colors hover:border-primary/50 hover:bg-muted/60 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {it.label}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </Panel>
      )}

      <section
        data-panel=""
        aria-label="Chat"
        className={
          expanded
            ? "flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card shadow-lg"
            : "flex min-w-0 flex-col rounded-xl border bg-card shadow-sm overflow-hidden min-h-[540px] max-h-[calc(100vh-180px)]"
        }
      >
        <div data-panel-head="" className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Bot className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold">RV Clothing Assistant</h2>
              <div className="text-xs text-muted-foreground">
                Ask in English, Tamil or Tanglish — the numbers come from your own records
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {status?.can_manage && (
              <Button variant="outline" size="sm" onClick={() => navigate("/intelligence/settings")}>
                <Settings2 className="mr-1 h-3.5 w-3.5" />
                AI settings
              </Button>
            )}
            {messages.length > 0 && (
              <Button variant="outline" size="sm" onClick={() => void clearChat()} title="Clear conversation">
                <Trash2 className="mr-1 h-3.5 w-3.5" />
                Clear
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => setExpanded((x) => !x)}
              title={expanded ? "Exit full window (Esc)" : "Expand to full window"}
            >
              {expanded ? (
                <>
                  <Minimize2 className="mr-1 h-3.5 w-3.5" />
                  Exit full (Esc)
                </>
              ) : (
                <>
                  <Maximize2 className="mr-1 h-3.5 w-3.5" />
                  Full window
                </>
              )}
            </Button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {messages.length === 0 ? (
            <div className="mx-auto max-w-2xl py-6 text-center space-y-5">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                <Sparkles className="h-6 w-6" />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-base font-semibold">
                  Hello{user?.name ? `, ${user.name.split(" ")[0]}` : ""}! What would you like to check?
                </h2>
                <p className="text-xs text-muted-foreground">
                  Ask about counter and school sales, low stock, fabric rolls, cutting waste, work cards, school stalls,
                  student advances, or how to do any task in the ERP.
                </p>
                {status && !status.ai && (
                  <p className="text-xs text-muted-foreground">
                    Working in plain mode: answers come from your records and the app guide.
                    {status.can_manage && " Add a key in AI settings to get written explanations."}
                  </p>
                )}
              </div>
              <div className="grid gap-2 sm:grid-cols-2 text-left">
                {starters.map((s) => (
                  <button
                    key={s.label}
                    type="button"
                    disabled={sending}
                    onClick={() => void ask(s.label, s.tool, s.args)}
                    className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-input bg-card p-3 text-xs font-medium shadow-xs transition-colors hover:border-primary/50 hover:bg-muted/50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span>{s.label}</span>
                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m) => (
              <div
                key={m.id}
                className={`flex gap-2.5 ${m.role === "user" ? "justify-end" : "justify-start"}`}
              >
                {m.role === "assistant" && (
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <Bot className="h-4 w-4" />
                  </div>
                )}
                <div
                  className={`max-w-full space-y-3 rounded-2xl px-3.5 py-2.5 text-sm ${
                    m.role === "user"
                      ? "max-w-[82%] bg-primary text-primary-foreground"
                      : "w-full border bg-muted/20 text-foreground"
                  }`}
                >
                  {m.role === "user" ? (
                    <div className="whitespace-pre-wrap">{m.text}</div>
                  ) : m.layout === "dashboard" && m.cards && m.cards.length > 0 ? (
                    <DashboardReply
                      text={m.text}
                      cards={m.cards}
                      preferredView={m.view}
                      startWithTable={Boolean(m.table)}
                    />
                  ) : (
                    <>
                      <AiMark text={m.text} />
                      {m.cards && m.cards.length > 0 && (
                        <div className="space-y-3 pt-1">
                          {m.cards.map((c, idx) => (
                            <DataCardView
                              key={`${c.tool}-${idx}`}
                              card={c}
                              preferredView={m.view}
                              startWithTable={Boolean(m.table)}
                            />
                          ))}
                        </div>
                      )}
                    </>
                  )}

                  {m.links && m.links.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {m.links.map((l) => (
                        <Button
                          key={l.to}
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => navigate(l.to)}
                          className="h-7 gap-1 px-2.5 text-xs"
                        >
                          {l.code && <span className="font-mono text-xs opacity-80">{l.code}</span>}
                          <span>{l.label}</span>
                          <ArrowUpRight className="h-3 w-3" />
                        </Button>
                      ))}
                    </div>
                  )}

                  {m.note && <div className="text-xs text-muted-foreground">{m.note}</div>}

                  {m.followups && m.followups.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {m.followups.map((f) => (
                        <Button
                          key={f}
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={sending}
                          onClick={() => void ask(f)}
                          className="h-7 rounded-full px-2.5 text-xs"
                        >
                          {f}
                        </Button>
                      ))}
                    </div>
                  )}

                  <div
                    className={`text-xs ${
                      m.role === "user" ? "text-primary-foreground/75 text-right" : "text-muted-foreground"
                    }`}
                  >
                    {formatTime(m.at)}
                  </div>
                </div>
                {m.role === "user" && (
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                    <UserIcon className="h-4 w-4" />
                  </div>
                )}
              </div>
            ))
          )}

          {sending && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              Checking your records…
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          )}
          <div ref={endRef} />
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void ask(input);
          }}
          className="border-t bg-background p-3"
        >
          <div className="flex items-end gap-2">
            <Textarea
              ref={inputRef}
              rows={1}
              aria-label="Message AI assistant"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void ask(input);
                }
              }}
              placeholder="e.g. Sales this month"
              className="max-h-28 min-h-[38px] flex-1 resize-none py-2"
            />
            <Button type="submit" size="sm" disabled={sending || !input.trim()} className="h-[38px] px-3.5">
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              <span className="ml-1.5 hidden sm:inline">Ask</span>
            </Button>
          </div>
        </form>
      </section>
    </div>
  );

  if (expanded) return chatBody;

  return (
    <Screen
      code="AI-01"
      title="AI Chat"
      description="Ask in English, Tamil or Tanglish about sales, stock, fabric rolls, cutting, work cards, schools and how to use the app."
    >
      {chatBody}
    </Screen>
  );
}
