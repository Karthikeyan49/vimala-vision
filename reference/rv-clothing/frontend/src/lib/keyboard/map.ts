/** The shortcuts of the ERP screens, shown by F1. The counter (/sales/pos) has its own keys and its own list. */
export const shortcutGroups: { title: string; keys: [string, string][] }[] = [
  { title: "Everywhere", keys: [
    ["F1", "This list"], ["Ctrl+K / Alt+G", "Search"], ["Ctrl+B", "Fold or open the side menu"], ["Esc", "Close the top box"],
  ] },
  { title: "On a page", keys: [
    ["Alt+C", "New"], ["Ctrl+S", "Save, also while typing"], ["/", "Go to the search box of the list"],
  ] },
  { title: "In a list", keys: [
    ["↑ / ↓", "Row above / below"], ["Enter", "Open the row"], ["Home / End", "First / last row"], ["Page Up / Page Down", "Page before / next page"],
  ] },
  { title: "In a form", keys: [
    ["Enter / Shift+Enter", "Next / previous box; after the last box, Save"], ["Tab / Shift+Tab", "Next / previous box or button"],
    ["Enter in a scan box", "Take the code"], ["Enter in a long text box", "New line"],
  ] },
];

export const keyboardEvent = (name: "search" | "help") => window.dispatchEvent(new Event(`erp-keyboard-${name}`));
