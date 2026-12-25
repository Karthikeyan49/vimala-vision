import { createContext } from "react";

/** Inside a panel: another panel there is only a heading with its content, never a box in a box. */
export const InPanelContext = createContext(false);
/** Inside a record (its page or its quick-look drawer): its sections are panels and its figures are cards. A pop-up resets both. */
export const InRecordContext = createContext(false);
/** On a form's own page, outside any section card: a FieldGroup there is a card of its own. */
export const FormPageContext = createContext(false);
