import { createContext, useContext } from "react";

/**
 * Ties a control to the <Field> around it (docs/UI-COMPONENT-GUIDE.md §5 "label every field"): the Field's label
 * names the control and its hint / error describes it, for screen readers and for tests that find a field by its
 * label. Dialogs and drawers reset it, so a pop-up opened from inside a field is not named after that field.
 */
export interface FieldLabelIds { labelId: string; descId: string | null }

export const FieldLabelContext = createContext<FieldLabelIds | null>(null);

type AriaProps = { "aria-label"?: string; "aria-labelledby"?: string; "aria-describedby"?: string };

/** The aria props a control inside a Field gets, unless it is labelled already. `valueId` adds the element showing its value (a dropdown's chosen option). */
export function useFieldAria(own: AriaProps, valueId?: string): AriaProps {
  const ctx = useContext(FieldLabelContext);
  if (!ctx || own["aria-label"] || own["aria-labelledby"]) return {};
  return {
    "aria-labelledby": valueId ? `${ctx.labelId} ${valueId}` : ctx.labelId,
    ...(ctx.descId && !own["aria-describedby"] ? { "aria-describedby": ctx.descId } : {}),
  };
}
