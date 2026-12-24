import { cloneElement, isValidElement, useState, type ReactElement, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ListExport } from "@/components/raymond/ListExport";
import { RowActionsMenu } from "@/components/RowActionsMenu";
import { cn } from "@/lib/utils";
import { flatNodes } from "./flatNodes";
import { HeadMenuContext } from "./headMenu";

/** How many buttons a page's head shows before the rest fold under "More". */
const SHOWN = 3;

/** `data-keep`: the other half of a decision (Decline beside Approve) or the page's everyday button never folds. */
const isKept = (n: ReactNode) => isValidElement(n) && "data-keep" in (n.props as object);
/** The page's own menu closes the row, wherever the page wrote it, and takes the buttons that do not fit. */
const isMenu = (n: ReactNode) => isValidElement(n) && (n.type === ListExport || n.type === RowActionsMenu);
const isButton = (n: ReactNode): n is ReactElement<ButtonProps> => isValidElement(n) && n.type === Button;
const isMain = (n: ReactNode) => isButton(n) && (n.props.variant ?? "default") === "default";
const isDanger = (n: ReactNode) => isButton(n) && ["destructive", "destructiveOutline"].includes(n.props.variant ?? "");

/**
 * The buttons of a record, for every screen: the main step (solid blue) first, then one or two everyday ones, and
 * everything else under "More", with cancel / delete last. A page wrote its buttons in any order and all looked
 * equal: an order had eleven. Pages keep listing them as before; the bar decides what shows. Four or fewer stay as
 * they are. Anything that is not a plain button (a file picker, a menu with its own state) always stays in view.
 */
export function ActionBar({ children, className, mainLast = false }: {
  children: ReactNode; className?: string;
  /** On a record's header the main step stands at the right end, as the last button. */
  mainLast?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const all = flatNodes(children);
  const main = all.filter(isMain);
  const own = all.filter((n) => !isMain(n) && (!isButton(n) || isKept(n)));
  const rest = all.filter((n) => isButton(n) && !isMain(n) && !isDanger(n) && !isKept(n));
  const danger = all.filter((n) => isDanger(n) && !isKept(n));
  const fold = all.length > SHOWN + 1;
  const free = Math.max(0, SHOWN - main.length - own.length);
  // The main step leads; the others keep the order the page gave them.
  const inView = new Set<ReactNode>(fold ? [...rest.slice(0, free), ...own] : [...rest, ...own, ...danger]);
  const shown = [...(mainLast ? [] : main), ...all.filter((n) => inView.has(n) && !isMenu(n))];
  const menus = all.filter(isMenu);
  const more = fold ? [...rest.slice(free), ...danger] : [];
  if (!all.length) return null;
  return (
    <div className={cn("flex min-w-0 max-w-full flex-wrap items-center gap-2", className)}>
      {shown}
      {menus.map((m, i) => (
        <HeadMenuContext.Provider key={i} value={{ record: mainLast, extra: i === menus.length - 1 ? more as ReactElement<ButtonProps>[] : [] }}>{m}</HeadMenuContext.Provider>
      ))}
      {more.length > 0 && menus.length === 0 && (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button type="button" size="sm" variant="outline" aria-label="More actions"><MoreHorizontal className="h-4 w-4" /> More</Button>
          </PopoverTrigger>
          {/* The focus is left alone on closing: the chosen action often opens a pop-up of its own. */}
          <PopoverContent align="end" className="w-60 p-1" onCloseAutoFocus={(e) => e.preventDefault()}>
            <div className="flex flex-col" onClick={() => setOpen(false)}>
              {more.map((n, i) => {
                const b = n as ReactElement<ButtonProps>;
                const bad = isDanger(b);
                return cloneElement(b, {
                  variant: "ghost", size: "sm",
                  className: cn("w-full justify-start rounded-md px-2.5 font-normal", bad && "text-destructive hover:bg-destructive/10 hover:text-destructive",
                    bad && i > 0 && !isDanger(more[i - 1]) && "mt-1"),
                });
              })}
            </div>
          </PopoverContent>
        </Popover>
      )}
      {mainLast && main}
    </div>
  );
}

export default ActionBar;
