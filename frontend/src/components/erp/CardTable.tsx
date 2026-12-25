import { useLayoutEffect, type ReactNode } from "react";
import { useTableCards } from "@/hooks/useTableCards";
import { cn } from "@/lib/utils";
import "@/styles/card-table.css";

/**
 * Around a table a page writes by itself (merged cells, boxes with rules of their own): where it does not fit, each row
 * becomes a card like MiniTable's. The headings over the values are taken from the table's own <th>s. `always`: at any
 * width, for a form's lines; without it a wide screen scrolls.
 */
export function CardTable({ children, always = false, columns, className }: { children: ReactNode; always?: boolean; /** How many columns now, when that changes. */ columns?: number; className?: string }) {
  const { box, cards } = useTableCards(columns, always);
  useLayoutEffect(() => {
    if (!cards || !box.current) return;
    const heads = [...box.current.querySelectorAll<HTMLElement>(":scope > table > thead > tr:last-child > th")].map((h) => h.innerText.trim());
    for (const row of box.current.querySelectorAll<HTMLTableRowElement>(":scope > table > tbody > tr")) {
      let col = 0;
      for (const cell of row.cells) {
        const label = cell.colSpan > 1 ? "" : heads[col] ?? "";
        if (label) cell.dataset.label = label; else cell.dataset.control = "";
        col += cell.colSpan;
      }
    }
  });
  return <div ref={box} data-card-table="" data-line-table={always ? "" : undefined} data-cards={cards ? "" : undefined} className={cn("overflow-x-auto rounded-lg border", className)}>{children}</div>;
}

export default CardTable;
