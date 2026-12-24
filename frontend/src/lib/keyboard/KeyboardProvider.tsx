import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { installKeyboard } from "./engine";
import { keyboardEvent, shortcutGroups } from "./map";
import "./keyboard.css";

/** Installs the shortcuts and shows their list (F1). */
export function KeyboardProvider() {
  const [help, setHelp] = useState(false);

  useEffect(() => {
    const open = () => setHelp(true);
    window.addEventListener("erp-keyboard-help", open);
    return () => window.removeEventListener("erp-keyboard-help", open);
  }, []);
  useEffect(() => installKeyboard({ help: () => setHelp(true), search: () => keyboardEvent("search") }), []);

  return (
    <Dialog open={help} onOpenChange={setHelp}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Keys that work on the office screens.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
          {shortcutGroups.map((group) => (
            <section key={group.title}>
              <h2 className="mb-2 text-sm font-semibold">{group.title}</h2>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                {group.keys.map(([key, what]) => (
                  <div key={key} className="contents">
                    <dt><kbd className="rounded border border-border bg-muted px-1.5 py-0.5 text-[11px] font-medium">{key}</kbd></dt>
                    <dd>{what}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
