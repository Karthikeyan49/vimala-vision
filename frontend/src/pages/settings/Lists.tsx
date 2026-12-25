import { useState } from "react";
import { ArrowDown, ArrowUp, Eye, EyeOff, Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { Screen } from "@/components/erp/Screen";
import { Panel } from "@/components/erp/Panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { api } from "@/lib/api/admin";
import { errorMessage } from "@/lib/api/errors";
import { askReason } from "@/lib/confirm";
import { cn } from "@/lib/utils";

interface WordList { key: string; title: string; words: { id: number; label: string; is_active: boolean }[] }

/** The words in dropdowns. A word is hidden, never deleted, so old records keep theirs. */
export default function Lists() {
  const { data, error, reload } = useFetch<WordList[]>("/admin/lists");
  const { canEdit } = useAuth();
  const edit = canEdit("lists");
  const run = async (work: Promise<unknown>) => { try { await work; await reload(); } catch (e) { toast.error(errorMessage(e)); } };
  return (
    <Screen code="ST-03" title="Lists" description="The words offered in dropdowns. Hide a word you no longer use; records that have it keep it.">
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="grid items-start gap-5 md:grid-cols-2 xl:grid-cols-3">
        {!data && !error && Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-52 w-full" />)}
        {data?.map((l) => (
          <Panel key={l.key} title={l.title} flush>
            <ul className="divide-y">
              {l.words.map((w, i) => (
                <li key={w.id} className="flex items-center gap-1 px-4 py-2 text-sm">
                  <span className={cn("min-w-0 flex-1 break-words", !w.is_active && "text-muted-foreground line-through")}>{w.label}</span>
                  {edit && <>
                    <Icon label={`Move ${w.label} up`} disabled={i === 0} onClick={() => void run(api.put(`/admin/lists/word/${w.id}`, { move: "up" }))}><ArrowUp /></Icon>
                    <Icon label={`Move ${w.label} down`} disabled={i === l.words.length - 1} onClick={() => void run(api.put(`/admin/lists/word/${w.id}`, { move: "down" }))}><ArrowDown /></Icon>
                    <Icon label={`Rename ${w.label}`} onClick={async () => { const label = await askReason({ title: "Rename", label: "Name", submit: "Save", initial: w.label }); if (label && label !== w.label) void run(api.put(`/admin/lists/word/${w.id}`, { label })); }}><Pencil /></Icon>
                    <Icon label={w.is_active ? `Hide ${w.label}` : `Show ${w.label}`} onClick={() => void run(api.put(`/admin/lists/word/${w.id}`, { is_active: !w.is_active }))}>{w.is_active ? <EyeOff /> : <Eye />}</Icon>
                  </>}
                </li>
              ))}
              {!l.words.length && <li className="px-4 py-3 text-sm text-muted-foreground">Empty</li>}
            </ul>
            {edit && <AddWord onAdd={(label) => run(api.post(`/admin/lists/${l.key}`, { label }))} />}
          </Panel>
        ))}
      </div>
    </Screen>
  );
}

const Icon = ({ label, children, ...p }: { label: string; children: React.ReactNode; onClick: () => void; disabled?: boolean }) => (
  <button type="button" aria-label={label} title={label} {...p} className="grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:cursor-default disabled:opacity-30 [&_svg]:h-4 [&_svg]:w-4">{children}</button>
);

function AddWord({ onAdd }: { onAdd: (label: string) => Promise<void> }) {
  const [text, setText] = useState("");
  const add = () => { if (text.trim()) void onAdd(text.trim()).then(() => setText("")); };
  return (
    <form className="flex gap-2 border-t p-3" onSubmit={(e) => { e.preventDefault(); add(); }}>
      <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a word" aria-label="Add a word" className="h-9" />
      <Button type="submit" size="sm" variant="outline" className="h-9" disabled={!text.trim()}><Plus className="h-4 w-4" /> Add</Button>
    </form>
  );
}
