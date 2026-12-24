import { createContext, useContext, useState, type ComponentProps, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Navigate, useLocation } from "react-router-dom";
import { ActionBar } from "@/components/erp/ActionBar";
import { Screen } from "@/components/erp/Screen";

/** Where the open section of a home puts its buttons: beside the home's own, in the page's one header. */
const HeadSlot = createContext<HTMLElement | null>(null);

/** A page that joins several registers under tabs (Work Cards, Setup): one title, one row of buttons. */
export function ProductionHome({ actions, children, ...screen }: ComponentProps<typeof Screen>) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <HeadSlot.Provider value={slot}>
      <Screen {...screen} actions={<>{actions}<span key="slot" ref={setSlot} data-section-actions="" className="contents" /></>}>{children}</Screen>
    </HeadSlot.Provider>
  );
}

/** Buttons of the open section, drawn in the header of its home. */
export function SectionActions({ children }: { children: ReactNode }) {
  const slot = useContext(HeadSlot);
  return slot ? createPortal(<ActionBar className="contents">{children}</ActionBar>, slot) : <div className="flex justify-end"><ActionBar>{children}</ActionBar></div>;
}

/** The same register, with its actions intact, inside a Manufacturing home or at its legacy URL. */
export function ProductionPanel({ embedded = false, ...props }: ComponentProps<typeof Screen> & { embedded?: boolean }) {
  if (!embedded) return <Screen {...props} />;
  return <section className="space-y-4" aria-label={props.title}>
    {props.actions && <SectionActions>{props.actions}</SectionActions>}
    {props.children}
  </section>;
}

export function ProductionLegacyRedirect({ to, section }: { to: string; section: string }) {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  params.set("section", section);
  return <Navigate replace to={`${to}?${params}`} state={location.state} />;
}
