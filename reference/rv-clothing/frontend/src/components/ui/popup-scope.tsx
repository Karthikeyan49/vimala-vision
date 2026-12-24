import type { ReactNode } from "react";
import { FieldLabelContext } from "@/lib/fieldLabel";
import { FormPageContext, InPanelContext, InRecordContext } from "@/lib/panelContext";

/** A pop-up or drawer starts afresh: it is not named after the field it was opened from, and not drawn like the record or page behind it. */
export function PopupScope({ children }: { children: ReactNode }) {
  return (
    <FieldLabelContext.Provider value={null}>
      <InRecordContext.Provider value={false}>
        <InPanelContext.Provider value={false}>
          <FormPageContext.Provider value={false}>{children}</FormPageContext.Provider>
        </InPanelContext.Provider>
      </InRecordContext.Provider>
    </FieldLabelContext.Provider>
  );
}
