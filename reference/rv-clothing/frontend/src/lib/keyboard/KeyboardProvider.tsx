import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/forms";
import { installKeyboard } from "./engine";
import { keyboardEvent, shortcutGroups } from "./map";
import "./keyboard.css";

/**
 * Installs the shortcuts and shows their list. The counter keeps its own keys and its own list: the engine is off
 * there except for Ctrl+K, and the header's shortcuts button opens the counter's list (its F1), which also pauses the billing keys.
 */
export function KeyboardProvider() {
  const { pathname } = useLocation();
  const [help, setHelp] = useState(false);
  const counter = pathname === "/sales/pos";

  useEffect(() => {
    const open = () => {
      const taken = counter && !window.dispatchEvent(new KeyboardEvent("keydown", { key: "F1", cancelable: true }));
      if (!taken) setHelp(true);
    };
    window.addEventListener("erp-keyboard-help", open);
    return () => window.removeEventListener("erp-keyboard-help", open);
  }, [counter]);
  useEffect(() => {
    if (!counter) return installKeyboard({ help: () => setHelp(true), search: () => keyboardEvent("search") });
    // Search is the one page key the counter shares.
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      if (!e.repeat) keyboardEvent("search");
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [counter]);

  return (
    <Dialog open={help} onOpenChange={setHelp}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>The counter has its own keys. Press F1 there to see them.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
          {shortcutGroups.map((group) => (
            <section key={group.title}>
              <h2 className="mb-2 text-sm font-semibold">{group.title}</h2>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                {group.keys.map(([key, what]) => <div key={key} className="contents"><dt><Kbd>{key}</Kbd></dt><dd>{what}</dd></div>)}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
