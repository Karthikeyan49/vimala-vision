import { useState } from "react";
import { Check, ChevronsUpDown, Loader2, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem,
  CommandList, CommandSeparator,
} from "@/components/ui/command";
import { staffRoleApi, type StaffRoleOption } from "@/lib/api/staffRoles";

/**
 * The staff role picker — choose one, or add one that did not exist.
 *
 * ## Why this is not `CreatableCombobox`
 *
 * It looks like it and behaves like it on purpose, but the thing behind it is
 * different in kind. `CreatableCombobox` saves free text into a settings row: a
 * new customer type is a WORD, and adding one changes what a dropdown offers
 * and nothing else. A staff role is a PERMISSION BOUNDARY — the key that
 * `staff_role_modules` hangs module grants off, that the middleware checks on
 * every request, and that decides whether somebody gets the technician portal.
 *
 * Three things follow from that, and each is why this file exists:
 *
 *   * Adding is owner-only, and the server enforces it. Anyone may read the
 *     list, because anyone filling the employee form has to see the choices.
 *   * A new role opens NOTHING until somebody grants it modules in Access
 *     Control. The toast says so, because a role that appeared to work and then
 *     locked its holder out of every page is worse than one that says up front
 *     what it still needs.
 *   * A role cannot be deleted while anyone holds it — the × is only offered on
 *     custom roles with nobody on them, and the server checks again.
 */
export function RoleCombobox({
  value,
  onChange,
  roles,
  onRolesChange,
  loading = false,
  disabled = false,
  className,
  id,
}: {
  value: string;
  onChange: (value: string) => void;
  roles: StaffRoleOption[];
  /** Called with the refreshed list after a role is added or removed. */
  onRolesChange: (roles: StaffRoleOption[]) => void;
  loading?: boolean;
  disabled?: boolean;
  className?: string;
  id?: string;
}) {
  const [open, setOpen]     = useState(false);
  const [query, setQuery]   = useState("");
  const [busy, setBusy]     = useState(false);

  const needle   = query.trim().toLowerCase();
  const filtered = roles.filter(
    (r) => r.label.toLowerCase().includes(needle) || r.value.includes(needle),
  );
  // An exact match on either the label or the key: typing "L3 Lead" or
  // "l3_lead" is choosing the role that exists, not asking for a second one.
  const exact = roles.some(
    (r) => r.label.toLowerCase() === needle || r.value === needle,
  );
  const canAdd = needle.length > 0 && !exact;

  const selected = roles.find((r) => r.value === value);

  const close = () => { setQuery(""); setOpen(false); };

  const add = async () => {
    const label = query.trim();
    if (!label || busy) return;
    setBusy(true);
    try {
      const created = await staffRoleApi.create(label);
      onRolesChange(await staffRoleApi.list());
      onChange(created.value);
      toast.success(
        `“${created.label}” added. It can open nothing until you grant it modules in Settings → Access Control.`,
      );
      close();
    } catch (err) {
      // Loudly, not silently. CreatableCombobox falls back to using the value
      // locally when the save fails, which is right for a word on a form and
      // wrong here: a role the server never stored cannot be saved onto an
      // employee — the save would come back 422 — so pretending it exists just
      // moves the failure somewhere more confusing.
      toast.error(err instanceof Error ? err.message : "Could not add that role");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (e: React.MouseEvent, role: StaffRoleOption) => {
    e.preventDefault();
    e.stopPropagation();
    if (busy) return;
    setBusy(true);
    try {
      await staffRoleApi.remove(role.value);
      onRolesChange(await staffRoleApi.list());
      if (value === role.value) onChange("");
      toast.success(`“${role.label}” removed`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not remove that role");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Popover open={open} onOpenChange={(v) => { setOpen(v); if (!v) setQuery(""); }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-label="Role"
          disabled={disabled}
          className={cn(
            "flex h-9 w-full items-center justify-between rounded-md border border-input bg-field px-3 py-2 text-sm ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50",
            className,
          )}
        >
          <span className={selected ? "text-foreground" : "text-muted-foreground"}>
            {selected?.label ?? "Select a role…"}
          </span>
          {loading || busy
            ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            : <ChevronsUpDown className="h-4 w-4 shrink-0 text-muted-foreground" />}
        </button>
      </PopoverTrigger>

      <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput
            placeholder="Search or type to add…"
            value={query}
            onValueChange={setQuery}
            onKeyDown={(e) => {
              if (e.key === "Enter" && canAdd) { e.preventDefault(); add(); }
            }}
          />
          <CommandList>
            {filtered.length === 0 && !canAdd && (
              <CommandEmpty className="py-3 text-center text-sm text-muted-foreground">
                {loading ? "Loading…" : "No role matches"}
              </CommandEmpty>
            )}

            {filtered.length > 0 && (
              <CommandGroup>
                {filtered.map((role) => (
                  <CommandItem
                    key={role.value}
                    value={role.value}
                    onSelect={() => { onChange(role.value); close(); }}
                    className="group flex items-center justify-between"
                  >
                    <div className="flex items-center gap-2">
                      <Check className={cn("h-4 w-4 shrink-0",
                        value === role.value ? "opacity-100 text-primary" : "opacity-0")} />
                      <span>{role.label}</span>
                    </div>
                    {/* Only a custom role nobody holds. The server refuses the
                        other two cases anyway; not drawing the × is what stops
                        somebody trying and being told no. */}
                    {role.custom && role.in_use === 0 && (
                      <button
                        type="button"
                        onClick={(e) => remove(e, role)}
                        className="ml-2 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100"
                        title={`Remove ${role.label}`}
                        aria-label={`Remove the role ${role.label}`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </CommandItem>
                ))}
              </CommandGroup>
            )}

            <>
              {filtered.length > 0 && <CommandSeparator />}
              <CommandGroup>
                <CommandItem
                  value={`__add__${query}`}
                  disabled={!canAdd}
                  onSelect={() => { if (canAdd) add(); }}
                  className={cn(canAdd ? "text-primary" : "text-muted-foreground")}
                >
                  {busy
                    ? <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    : <Plus className="mr-2 h-4 w-4" />}
                  {canAdd ? <>Add &ldquo;{query.trim()}&rdquo; as a role</> : "Type a name to add a role"}
                </CommandItem>
              </CommandGroup>
            </>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
