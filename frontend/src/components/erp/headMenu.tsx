/* eslint-disable react-refresh/only-export-components -- a context and what draws its items live together */
import { cloneElement, createContext, useContext, type ReactElement, type ReactNode } from "react";
import { MoreHorizontal, MoreVertical } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/**
 * A head has ONE menu. When a page brings its own (Export, or a record's ⋮), ActionBar hands it the buttons that did
 * not fit, instead of drawing "More" beside it. Null everywhere else: a row's ⋮ in a table is not touched.
 */
export interface HeadMenu { extra: ReactElement<ButtonProps>[]; /** On a record: the trigger is a button of the same height and shape as its neighbours. */ record: boolean }
export const HeadMenuContext = createContext<HeadMenu | null>(null);

const isBad = (b: ReactElement<ButtonProps>) => ["destructive", "destructiveOutline"].includes(b.props.variant ?? "");

/** The folded buttons as lines of the menu, cancel and delete last. */
export function ExtraMenuItems() {
  const menu = useContext(HeadMenuContext);
  return <>{menu?.extra.map((b, i) => (
    <DropdownMenuItem key={b.key ?? i} asChild disabled={b.props.disabled}>
      {cloneElement(b, { variant: "ghost", size: "sm", className: cn("h-auto w-full justify-start whitespace-normal px-2 text-left font-normal", isBad(b) && "text-destructive hover:text-destructive focus:text-destructive") })}
    </DropdownMenuItem>
  ))}</>;
}

/** What opens the menu: "More" on a record, a ⋮ on a list page and on a row. */
export function useMenuTrigger(label: string, plain: ReactNode): ReactNode {
  const menu = useContext(HeadMenuContext);
  if (!menu) return plain;
  return menu.record || menu.extra.length > 0
    ? <Button type="button" size="sm" variant="outline" aria-label={menu.extra.length ? "More actions" : label}><MoreHorizontal className="h-4 w-4" /> More</Button>
    : <Button type="button" size="icon" variant="outline" aria-label={label} title={label}><MoreVertical className="h-4 w-4" /></Button>;
}
