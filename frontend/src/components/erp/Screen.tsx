import type { ReactNode } from "react";
import { RecordListPage } from "@/components/RecordListPage";
import { PageHead } from "./PageHead";

/**
 * One screen: its head (PageHead: title, purpose behind "?", buttons on the right), then the status tabs and the list.
 * Wraps RecordListPage, so record-list.css styles the table.
 */
export function Screen({
  code,
  title,
  description,
  subtitle,
  backTo,
  backLabel,
  actions,
  children,
  className,
}: {
  code: string;
  title: string;
  /** What the page is for: behind the "?" beside the title. */
  description: string;
  /** One short line under the title, for the few pages that need one. */
  subtitle?: string;
  /** A page under another one (one report): the way back. */
  backTo?: string;
  backLabel?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <RecordListPage className={className}>
      <PageHead title={title} code={code} help={description} subtitle={subtitle} backTo={backTo} backLabel={backLabel} actions={actions} />
      {children}
    </RecordListPage>
  );
}

/** Tabs + list card kept together, so the tab strip sits on the card's top edge. */
export function TabbedList({ children }: { children: ReactNode }) {
  return <div className="space-y-0">{children}</div>;
}

export { FigureRow } from "./FigureRow";
