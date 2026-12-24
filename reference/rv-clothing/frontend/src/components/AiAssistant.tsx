import { useEffect, useRef, useState } from "react";
import { useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { useLocation, useNavigate } from "react-router-dom";
import { ArrowRight, ExternalLink, Loader2, Send, Sparkles } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { type ChatReply, fmtFigure } from "@/lib/intelligence";
import { routeTitle } from "@/lib/navigation";
import { screenCode } from "@/lib/hubs";
import { cn } from "@/lib/utils";
import { AiMark } from "@/components/intelligence/AiMark";

interface Answer {
  answer: string;
  links: { label: string; url: string; code?: string | null }[];
  facts: { kind: string; title: string; rows: string[] }[];
  source: "llm" | "knowledge";
}
interface Turn { q: string; a?: Answer; error?: string }

/**
 * The assistant panel. It answers "where / how do I …" from the AI base
 * (backend/ai/*.json — screens, flows, endpoint rules) and live figures read
 * with this user's own permissions and locations. It is read-only: it links to
 * the screen where the person acts, and never changes data itself.
 */
export function AiAssistant({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [q, setQ] = useState("");
  useUnsavedChanges(!!q, "assistant-prompt", () => setQ(""));
  const [busy, setBusy] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const { pathname } = useLocation();
  const previousPath = useRef(pathname);
  useEffect(() => {
    if (previousPath.current !== pathname) onOpenChange(false);
    previousPath.current = pathname;
  }, [pathname, onOpenChange]);
  const navigate = useNavigate();
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.get<string[]>("/ai/suggestions").then((r) => setSuggestions(r.data ?? [])).catch(() => setSuggestions([]));
  }, []);
  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth" }); }, [turns]);

  const ask = async (question: string) => {
    const text = question.trim();
    if (!text || busy) return;
    setQ("");
    setBusy(true);
    setTurns((t) => [...t, { q: text }]);
    try {
      let answer: Answer;
      try {
        const res = await api.post<ChatReply>("/intelligence/chat", { message: text });
        const chat = res.data;
        answer = {
          answer: chat.text,
          links: (chat.links ?? []).map((l) => ({ label: l.label, url: l.to, code: l.code })),
          facts: (chat.cards ?? []).map((c) => ({
            kind: c.tool,
            title: c.title,
            rows: Object.entries(c.figures ?? {})
              .slice(0, 4)
              .map(([k, v]) => `${k}: ${fmtFigure(k, v, c.formats)}`),
          })),
          source: chat.source === "ai" ? "llm" : "knowledge",
        };
      } catch {
        const code = screenCode(pathname);
        const r = await api.post<Answer>("/ai/ask", {
          question: text,
          page: `${code ? code + " " : ""}${routeTitle(pathname)} (${pathname})`,
        });
        answer = r.data;
      }
      setTurns((t) => t.map((x, i) => (i === t.length - 1 ? { ...x, a: answer } : x)));
    } catch (e) {
      setTurns((t) => t.map((x, i) => (i === t.length - 1 ? { ...x, error: errorMessage(e) } : x)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
        <SheetHeader className="border-b px-5 py-4 text-left">
          <div className="flex items-center justify-between gap-2 pr-6">
            <SheetTitle className="flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-primary" /> Assistant
            </SheetTitle>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1 text-xs"
              onClick={() => {
                navigate("/intelligence/chat");
              }}
            >
              Open full chat <ExternalLink className="h-3 w-3" />
            </Button>
          </div>
          <SheetDescription>
            Ask where to do something, how a flow works, or for today&apos;s figures. It only reads — you act on the screen it links to.
          </SheetDescription>
        </SheetHeader>
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {turns.length === 0 && (
            <div className="space-y-2">
              <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Try</p>
              {suggestions.map((s) => (
                <button key={s} type="button" onClick={() => void ask(s)} className="block w-full cursor-pointer rounded-lg border border-input bg-card px-3 py-2 text-left text-sm transition-colors hover:border-primary/50 hover:bg-muted/40">{s}</button>
              ))}
            </div>
          )}
          {turns.map((t, i) => (
            <div key={i} className="space-y-2">
              <p className="ml-8 rounded-2xl rounded-br-sm bg-primary px-3 py-2 text-sm text-primary-foreground">{t.q}</p>
              {t.error && <p className="mr-8 rounded-2xl rounded-bl-sm bg-destructive/10 px-3 py-2 text-sm text-destructive">{t.error}</p>}
              {!t.a && !t.error && <p className="mr-8 flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Looking…</p>}
              {t.a && (
                <div className="mr-4 space-y-2 rounded-2xl rounded-bl-sm border bg-card px-3 py-2.5">
                  <div className="text-sm text-card-foreground"><AiMark text={t.a.answer} /></div>
                  {!!t.a.facts?.length && (
                    <div className="space-y-1.5 pt-1">
                      {t.a.facts.map((f, idx) => (
                        <div key={`${f.kind}-${idx}`} className="rounded-lg border bg-muted/20 px-2.5 py-1.5 text-xs">
                          <div className="font-semibold text-foreground">{f.title}</div>
                          {f.rows.map((row, ri) => (
                            <div key={ri} className="text-muted-foreground">{row}</div>
                          ))}
                        </div>
                      ))}
                    </div>
                  )}
                  {!!t.a.links.length && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {t.a.links.map((l) => (
                        <button key={l.url + l.label} type="button" onClick={() => { navigate(l.url); }}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-primary/40 bg-primary/5 px-2.5 py-1 text-xs font-medium text-primary transition-colors hover:border-primary hover:bg-primary/10">
                          {l.code && <span className="font-mono text-[10px] opacity-70">{l.code}</span>} {l.label} <ArrowRight className="h-3 w-3" />
                        </button>
                      ))}
                    </div>
                  )}
                  <p className={cn("text-[10px] uppercase tracking-wide text-muted-foreground")}>{t.a.source === "llm" ? "AI answer from live data" : "From the system guide and live data"}</p>
                </div>
              )}
            </div>
          ))}
          <div ref={end} />
        </div>
        <form className="flex gap-2 border-t p-3" onSubmit={(e) => { e.preventDefault(); void ask(q); }}>
          <Input aria-label="Ask a question" value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. How do I issue fabric to a unit?" maxLength={500} autoFocus />
          <Button type="submit" size="icon" disabled={busy || !q.trim()} aria-label="Ask">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}</Button>
        </form>
      </SheetContent>
    </Sheet>
  );
}

export default AiAssistant;
