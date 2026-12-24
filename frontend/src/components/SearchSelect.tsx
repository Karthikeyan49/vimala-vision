import * as React from "react";
import { Check, ChevronDown } from "lucide-react";

import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  SelectGroup,
  SelectLabel,
  SelectSeparator,
  SelectScrollUpButton,
  SelectScrollDownButton,
} from "@/components/ui/select";

/**
 * SearchSelect — the app's Select, with the search box always on.
 *
 * The owner asked for a search field in every dropdown. There are ~290 of them
 * and most build their options with `.map()` over live data (hubs, operators,
 * customers), so the lists that most need searching are exactly the ones whose
 * length isn't visible in the source.
 *
 * Radix's Select cannot host a focusable input inside its content — it owns
 * focus and steals keystrokes for its own typeahead — which is why the
 * searchable dropdowns already in the codebase (SearchableSelect,
 * RecordCombobox, CreatableCombobox) are all built on Popover + Command
 * instead. Converting every call site to that shape by hand would mean
 * rewriting each dropdown's children into an `options` array: ~290 edits, each
 * a chance to drop an option or change a label.
 *
 * So this module keeps the call sites exactly as they are. `Select` reads the
 * trigger and item elements it was given as a description of the dropdown,
 * then renders the Popover + Command version of it. A page opts in by changing
 * one import line:
 *
 *   -import { Select, SelectContent, ... } from "@/components/ui/select";
 *   +import { Select, SelectContent, ... } from "@/components/SearchSelect";
 *
 * `src/components/ui/select.tsx` is stock shadcn and is left untouched — this
 * file re-exports the parts it doesn't reinterpret, so the import swap is the
 * only change a page needs.
 */

/* ── The structural markers ───────────────────────────────────────────────────
 * SelectTrigger / SelectContent / SelectItem are never mounted. `Select` looks
 * for them by identity to learn the trigger's styling and the option list, so
 * they only need to be distinguishable component types that carry props.
 * Typed as the shadcn originals so existing call sites keep checking. */

export interface SelectTriggerProps
  extends React.ComponentPropsWithoutRef<"button"> {
  children?: React.ReactNode;
}
export const SelectTrigger = React.forwardRef<HTMLButtonElement, SelectTriggerProps>(
  (_props, _ref) => null,
);
SelectTrigger.displayName = "SearchSelectTrigger";

export interface SelectValueProps {
  placeholder?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
}
export const SelectValue = (_props: SelectValueProps) => null;
(SelectValue as React.FC).displayName = "SearchSelectValue";

export interface SelectContentProps {
  children?: React.ReactNode;
  className?: string;
  position?: string;
  /** Text for the search box. */
  searchPlaceholder?: string;
  /** Shown when the query matches nothing. */
  emptyText?: string;
}
export const SelectContent = (_props: SelectContentProps) => null;
(SelectContent as React.FC).displayName = "SearchSelectContent";

export interface SelectItemProps {
  value: string;
  children?: React.ReactNode;
  className?: string;
  disabled?: boolean;
  /** Extra text to match on — a code, a phone — that isn't in the label. */
  keywords?: string;
}
export const SelectItem = (_props: SelectItemProps) => null;
(SelectItem as React.FC).displayName = "SearchSelectItem";

export { SelectGroup, SelectLabel, SelectSeparator, SelectScrollUpButton, SelectScrollDownButton };

/* ── Reading the children ─────────────────────────────────────────────────── */

export interface Option {
  value: string;
  node: React.ReactNode;
  text: string;
  keywords: string;
  disabled: boolean;
  /** Heading of the <SelectGroup> this came from, if any. */
  group?: string;
}

/** Flatten an element tree to its text, so an option can be searched by what
 *  it reads as — including when the label is wrapped in spans or badges. */
function textOf(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  if (React.isValidElement(node)) {
    const el = node as React.ReactElement<{ children?: React.ReactNode }>;
    return textOf(el.props?.children);
  }
  return "";
}

/** Walk a subtree collecting every SelectItem, remembering the SelectGroup
 *  heading each one sat under. Conditionals and `.map()` output are already
 *  plain arrays/elements by the time they reach here, so they need no special
 *  handling — but `<></>` and nested groups do, hence the recursion. */
function collectOptions(node: React.ReactNode, group: string | undefined, out: Option[]): void {
  React.Children.forEach(node, (child) => {
    if (!React.isValidElement(child)) return;

    if (child.type === SelectItem) {
      const props = child.props as SelectItemProps;
      if (props.value === undefined || props.value === null) return;
      out.push({
        value: String(props.value),
        node: props.children,
        text: textOf(props.children),
        keywords: props.keywords ?? "",
        disabled: Boolean(props.disabled),
        group,
      });
      return;
    }

    const childProps = child.props as { children?: React.ReactNode };

    if (child.type === SelectGroup) {
      // A group's own <SelectLabel> becomes the heading for the items under it.
      let heading = group;
      React.Children.forEach(childProps.children, (grandchild) => {
        if (React.isValidElement(grandchild) && grandchild.type === SelectLabel) {
          heading = textOf((grandchild.props as { children?: React.ReactNode }).children);
        }
      });
      collectOptions(childProps.children, heading, out);
      return;
    }

    if (childProps?.children) collectOptions(childProps.children, group, out);
  });
}

/** The option list a `<SelectContent>`'s children describe. Exported because
 *  this is the part that has to be right: every dropdown in the app now gets
 *  its options through here, and a miss shows up as a silently short list
 *  rather than an error. */
export function readOptions(children: React.ReactNode): Option[] {
  const out: Option[] = [];
  collectOptions(children, undefined, out);
  return out;
}

/** Pull the one element of a given type out of a child list. */
function findChild(node: React.ReactNode, type: unknown): React.ReactElement | null {
  let found: React.ReactElement | null = null;
  React.Children.forEach(node, (child) => {
    if (found || !React.isValidElement(child)) return;
    if (child.type === type) {
      found = child;
      return;
    }
    const childProps = child.props as { children?: React.ReactNode };
    if (childProps?.children) found = findChild(childProps.children, type);
  });
  return found;
}

/* ── The dropdown ─────────────────────────────────────────────────────────── */

export interface SelectProps {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
  required?: boolean;
  name?: string;
  children?: React.ReactNode;
}

export function Select({
  value,
  defaultValue,
  onValueChange,
  disabled,
  required,
  name,
  children,
}: SelectProps) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  // Uncontrolled use is rare here but real (a few filter bars pass only
  // defaultValue), so keep an internal value for that case.
  const [internal, setInternal] = React.useState(defaultValue ?? "");
  const current = value !== undefined ? value : internal;

  const trigger = findChild(children, SelectTrigger);
  const content = findChild(children, SelectContent);
  const triggerProps = (trigger?.props ?? {}) as SelectTriggerProps;
  const contentProps = (content?.props ?? {}) as SelectContentProps;

  const placeholder =
    (findChild(triggerProps.children, SelectValue)?.props as SelectValueProps | undefined)
      ?.placeholder ?? "Select…";

  /**
   * Anything the call site put in the trigger BESIDE the value — a MapPin on a
   * location filter, a Building on a hub one. Radix rendered these; dropping
   * them silently changed how a filter bar reads, so they are carried over and
   * drawn ahead of the label. Matched by exclusion rather than by a prop, so a
   * call site needs no change to keep the icon it already has.
   */
  const adornments = React.Children.toArray(triggerProps.children).filter(
    (child) => React.isValidElement(child) && child.type !== SelectValue,
  );

  const options = React.useMemo(
    () => readOptions(contentProps.children),
    [contentProps.children],
  );

  const selected = options.find((option) => option.value === current) ?? null;

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((option) =>
      `${option.text} ${option.keywords}`.toLowerCase().includes(q),
    );
  }, [options, query]);

  // Group headings are only worth drawing when the list actually has them.
  const groups = React.useMemo(() => {
    const order: Array<string | undefined> = [];
    for (const option of filtered) {
      if (!order.includes(option.group)) order.push(option.group);
    }
    return order;
  }, [filtered]);

  const choose = (next: string) => {
    if (value === undefined) setInternal(next);
    onValueChange?.(next);
    setQuery("");
    setOpen(false);
  };

  const isDisabled = disabled || triggerProps.disabled;

  return (
    <>
      {/* Keeps the dropdown submittable inside a plain <form>, the way the
          Radix Select it replaces was. */}
      {name && <input type="hidden" name={name} value={current} required={required} />}

      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setQuery("");
        }}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            role="combobox"
            aria-expanded={open}
            aria-label={triggerProps["aria-label"]}
            id={triggerProps.id}
            disabled={isDisabled}
            className={cn(
              "flex h-10 w-full items-center gap-2 rounded-md border border-input bg-field px-3 py-2 text-sm ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50",
              triggerProps.className,
            )}
          >
            {adornments}
            <span
              className={cn(
                "line-clamp-1 min-w-0 text-left",
                selected ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {selected ? selected.node : placeholder}
            </span>
            {/* `mr-auto` on nothing and `ml-auto` here: the chevron is the only
                thing pinned to the right edge, so an icon sits next to its
                label instead of a whole trigger's width away from it. */}
            <ChevronDown className="ml-auto h-4 w-4 shrink-0 opacity-50" />
          </button>
        </PopoverTrigger>

        <PopoverContent
          // The popover matches the trigger, but some triggers are tiny — the
          // rows-per-page picker is 4.5rem — and a search box needs more room
          // than that, so it never goes narrower than 11rem.
          className={cn(
            "w-[--radix-popover-trigger-width] min-w-[11rem] p-0",
            contentProps.className,
          )}
          align="start"
        >
          <Command shouldFilter={false}>
            <CommandInput
              placeholder={contentProps.searchPlaceholder ?? "Search…"}
              value={query}
              onValueChange={setQuery}
            />
            <CommandList>
              {filtered.length === 0 && (
                <CommandEmpty className="py-3 text-center text-sm text-muted-foreground">
                  {contentProps.emptyText ?? "Nothing matches that"}
                </CommandEmpty>
              )}
              {groups.map((group) => (
                <CommandGroup key={group ?? "__ungrouped__"} heading={group}>
                  {filtered
                    .filter((option) => option.group === group)
                    .map((option) => (
                      <CommandItem
                        key={option.value}
                        value={option.value}
                        disabled={option.disabled}
                        onSelect={() => choose(option.value)}
                      >
                        <Check
                          className={cn(
                            "mr-2 h-4 w-4 shrink-0",
                            current === option.value ? "opacity-100 text-primary" : "opacity-0",
                          )}
                        />
                        <span className="truncate">{option.node}</span>
                      </CommandItem>
                    ))}
                </CommandGroup>
              ))}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </>
  );
}

export default Select;
