/**
 * The keyboard of the office screens. One listener on the document, installed by the dashboard shell only:
 * never on the technician phone app or the sign-in page.
 *
 * It listens before the page does, so a box with its own Enter must say so: put `data-own-enter` on the box or
 * around it and Enter goes to the page untouched.
 *
 * Enter moves from box to box only in forms marked data-record-form. Any other form keeps the browser's own Enter.
 *
 * Other hooks: data-page-actions (the buttons of a page head), data-list-card, data-list-filters, and
 * data-placeholder on a picker with nothing chosen.
 */
const FIELD = 'input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="file"]),textarea,select,[role="combobox"],[aria-haspopup="listbox"],[role="checkbox"],[role="radio"],[role="switch"]';
const FORM = "form[data-record-form]";
const DIALOG = '[role="dialog"],[role="alertdialog"]';
/** A list: the marked card, or the list page wrapper (components/RecordListPage). */
const LIST = "[data-list-card],.record-list";
const TOP_ROW = '[data-page-head],[role="toolbar"]';

const all = (root: ParentNode, selector: string) => Array.from(root.querySelectorAll<HTMLElement>(selector));
const last = <T,>(items: T[]): T | undefined => items[items.length - 1];
const shown = (el: HTMLElement) => !el.closest('[hidden],[inert],[data-state="closed"][role]:not([role="combobox"]):not([role="checkbox"]):not([role="radio"]):not([role="switch"])') && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
const visible = (el: HTMLElement) => shown(el) && !el.closest('[aria-hidden="true"]');
const enabled = (el: HTMLElement) => visible(el) && !el.matches(':disabled,[aria-disabled="true"],[readonly]') && el.tabIndex >= 0;
const isTyping = (el: HTMLElement) => !!el.closest('input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]),textarea,select,[contenteditable]:not([contenteditable="false"])');
const words = (el: HTMLElement) => el.textContent?.trim() ?? "";
const press = (el?: HTMLElement) => { if (el && enabled(el)) el.click(); };
const focus = (el?: HTMLElement) => { el?.focus(); el?.scrollIntoView({ block: "nearest", inline: "nearest" }); };
/** The boxes of a form in reading order. */
const fields = (root: ParentNode) => all(root, FIELD).filter((el) => enabled(el) && !el.closest(TOP_ROW));
/** A form's Save. A red button (cancel a ticket, delete) is never pressed by a shortcut. */
const submitButton = (form: ParentNode) => all(form, 'button[type="submit"]').find((b) => shown(b) && !b.classList.contains("bg-destructive"));
/** An open menu, picker or calendar. A tooltip is not one. */
const popupOpen = () => all(document, '[data-radix-popper-content-wrapper],[role="listbox"],[role="menu"]').some((p) => visible(p) && !p.querySelector('[role="tooltip"]'));

export interface KeyboardActions { help: () => void; search: () => void }

export function installKeyboard(actions: KeyboardActions): () => void {
  let marked: HTMLElement | undefined;
  let markedTabIndex: string | null = null;
  const unmark = () => {
    if (!marked) return;
    delete marked.dataset.keyboardHighlight;
    if (markedTabIndex === null) marked.removeAttribute("tabindex"); else marked.setAttribute("tabindex", markedTabIndex);
    marked = undefined;
  };
  const mark = (row: HTMLElement) => {
    unmark();
    marked = row;
    markedTabIndex = row.getAttribute("tabindex");
    row.dataset.keyboardHighlight = "";
    row.tabIndex = -1;
    focus(row);
  };
  const dialogs = () => all(document, DIALOG).filter((d) => visible(d) && !d.closest("[data-radix-popper-content-wrapper]"));
  const page = () => document.querySelector<HTMLElement>("main");

  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    const el = e.target instanceof HTMLElement ? e.target : document.body;
    const key = e.key.toLowerCase();
    const plain = !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
    const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey;
    const alt = e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
    const used = () => { e.preventDefault(); e.stopPropagation(); };

    // These work while typing too.
    if (ctrl && key === "k") { used(); if (!e.repeat) actions.search(); return; }
    if (plain && key === "f1") { used(); if (!e.repeat) actions.help(); return; }
    if (ctrl && key === "s") {
      used(); // never the browser's "save this web page"
      if (e.repeat) return;
      // A question on top (Discard? Are you sure?) is answered with its own buttons, not by saving what is behind it.
      const top = last(all(document, DIALOG).filter((d) => shown(d) && !d.closest("[data-radix-popper-content-wrapper]")));
      const scope = top ?? page();
      if (!scope) return;
      const own = el.closest("form");
      const form = own && scope.contains(own) ? own : all(scope, FORM).find(shown);
      const button = form && submitButton(form);
      if (button && !button.matches(':disabled,[aria-disabled="true"]')) {
        // Leaving the box first lets it settle what was typed (a date, a quantity) before the form is read.
        if (isTyping(el)) el.blur();
        window.setTimeout(() => button.click(), 0);
      }
      return;
    }

    // An open menu, picker or calendar owns arrows, Enter and Esc. Esc in a box is the box's own (Radix closes the top one).
    if (popupOpen() || key === "escape") return;

    const root = last(dialogs()) ?? page();
    if (!root) return;
    const typing = isTyping(el);

    if (key === "enter" && !e.ctrlKey && !e.altKey && !e.metaKey) {
      const form = el.closest<HTMLElement>(FORM);
      if (form && root.contains(form) && el.matches(FIELD) && !el.closest(TOP_ROW) && !el.closest("[data-own-enter]") && !el.matches('textarea,[type="checkbox"],[type="radio"],[role="checkbox"],[role="radio"],[role="switch"]')) {
        // A picker with nothing chosen opens; once something is chosen Enter moves on.
        if (el.matches('[role="combobox"],[aria-haspopup]') && !e.shiftKey && el.hasAttribute("data-placeholder")) return;
        used();
        const order = fields(form);
        focus(order[order.indexOf(el) + (e.shiftKey ? -1 : 1)] ?? (e.shiftKey ? el : submitButton(form)));
        return;
      }
    }

    if (alt && key === "g") { used(); if (!e.repeat) actions.search(); return; }
    if (alt && key === "c") {
      used();
      if (!e.repeat) press(all(root, "[data-page-actions] button,[data-page-actions] a,.record-list button,.record-list a").find((b) => enabled(b) && /^(new|add|record)\b/i.test(words(b))));
      return;
    }

    if (!plain) return;
    const search = all(root, '[data-list-filters] input,input[type="search"],.record-list input[placeholder^="Search"]').find(enabled);
    if (!typing && key === "/" && search) { used(); focus(search); return; }
    if (typing && !(key === "arrowdown" && el === search)) return;
    // Keys on buttons and links belong to them.
    if (!typing && el.closest('button,a,[role="tab"],[role="combobox"],[role="checkbox"],[role="radio"],[role="switch"]')) return;
    const list = el.closest<HTMLElement>(LIST) ?? all(root, LIST).find(visible);
    if (!list) return;
    const rows = all(list, "tbody tr").filter((row) => visible(row) && !row.querySelector("td[colspan]"));
    if (!rows.length) return;
    if (key === "pageup" || key === "pagedown") {
      const button = all(list, `[aria-label="${key === "pageup" ? "Previous" : "Next"} page"]`).find(enabled);
      if (button) { used(); unmark(); button.click(); }
      return;
    }
    if (["arrowup", "arrowdown", "home", "end"].includes(key)) {
      used();
      const at = rows.indexOf(marked ?? (el.closest("tr") as HTMLElement));
      const end = rows.length - 1;
      mark(rows[key === "home" ? 0 : key === "end" ? end : at < 0 ? (key === "arrowdown" ? 0 : end) : Math.max(0, Math.min(end, at + (key === "arrowdown" ? 1 : -1)))]);
      return;
    }
    if (key === "enter" && marked && list.contains(marked) && !e.repeat) { used(); marked.click(); }
  };
  const onFocus = (e: FocusEvent) => { if (marked && e.target !== marked) unmark(); };

  document.addEventListener("keydown", onKey, true);
  document.addEventListener("focusin", onFocus);
  return () => {
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("focusin", onFocus);
    unmark();
  };
}
