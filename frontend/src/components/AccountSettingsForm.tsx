import { useEffect, useState } from "react";
import { KeyRound, Loader2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { meApi } from "@/lib/api/mptv/me";
import { STAFF_ROLE_TITLES, type StaffRole } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import type { MyAccount } from "@/types/mptv/me";

/**
 * Your own login — the one thing about it you may change.
 *
 * WHAT THIS IS FOR
 *
 * Changing your own password. It used to also let you edit the email address
 * and phone number you sign in with, and that half is gone at the client's
 * request: the sign-in identifier is now set where the account is created, in
 * User Management, and cannot be changed from the account's own screen.
 *
 * The trade is deliberate and worth naming. Somebody whose number was mistyped
 * on the day they were hired can no longer fix it themselves — it is a job for
 * whoever holds User Management. What that buys is that a login's identity is
 * only ever changed by somebody who administers logins, which is not a
 * property this screen had while it could move an account onto any address.
 *
 * The password stays here, because the alternative is a staff member telling
 * somebody else what to set it to, which is the opposite of a password.
 *
 * WHY NAME AND ROLE ARE SHOWN BUT NOT EDITABLE
 *
 * `staff_role` is an HR fact. It lives on the employee record, it was set when
 * the person was hired, and the whole permission model reads it: what the
 * sidebar draws, which endpoints answer, whether a module is view or edit. A
 * box here that could change it would be a box that grants yourself any module
 * the owner had configured. So it is drawn as a fact, beside the name.
 *
 * The server agrees independently — the endpoint behind this screen never reads
 * a role out of the request body, so a hand-written call gets no further than
 * this form does.
 *
 * ONE FORM, TWO SHELLS
 *
 * The admin workspace and the technician's phone portal look nothing alike, but
 * this is the same account in both. The fields and the rules live here once;
 * each shell wraps them in its own furniture, so the two can never drift into
 * asking for different things.
 */
export function AccountSettingsForm({ className }: { className?: string }) {
  const [account, setAccount] = useState<MyAccount | null>(null);
  const [loading, setLoading] = useState(true);

  const [currentPassword, setCurrentPassword] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [savingPassword, setSavingPassword] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await meApi.get();
      setAccount(res.data ?? null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load your details");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  const savePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    // Checked here so the answer is instant, and again on the server so it is
    // true. A typo in a password nobody can read back locks you out of your own
    // account, which is not a mistake worth trusting one check with.
    if (!currentPassword) { toast.error("Enter your current password"); return; }
    if (password.length < 8) { toast.error("A new password needs at least 8 characters"); return; }
    if (password !== confirmation) { toast.error("The two new passwords do not match"); return; }

    setSavingPassword(true);
    try {
      const res = await meApi.changePassword({
        current_password: currentPassword,
        password,
        password_confirmation: confirmation,
      });
      toast.success(res.message ?? "Your password is changed");
      setCurrentPassword(""); setPassword(""); setConfirmation("");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not change your password");
    } finally {
      setSavingPassword(false);
    }
  };

  if (loading) {
    return (
      <div className={cn("flex items-center gap-2 p-6 text-sm text-muted-foreground", className)}>
        <Loader2 className="h-4 w-4 animate-spin" /> Loading your details…
      </div>
    );
  }

  const roleLabel = account?.role === "admin"
    ? "Administrator"
    : STAFF_ROLE_TITLES[account?.role as StaffRole] ?? account?.role ?? "—";

  return (
    <div className={cn("space-y-6", className)}>
      {/* ── what HR says, drawn as fact ─────────────────────────────────── */}
      <div className="rounded-xl border bg-muted/30 p-4">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <ShieldCheck className="h-4 w-4" />
          </span>
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <p className="text-sm font-medium text-card-foreground">{account?.name ?? "—"}</p>
              <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                {roleLabel}
              </span>
              {/* No hub here. This line named `employee.hub_name`, which is the
                  PRIMARY hub alone — so somebody posted to three was told, next
                  to their own name, that they belonged to one. On the phone
                  portal the full list is the card directly above this one, and
                  on the office shell the hub is not what this block is for:
                  it is the name and role HR owns, and the sentence underneath
                  is about exactly those two. */}
            </div>
          </div>
        </div>
      </div>

      {/* ── the password, and only the password ─────────────────────────── */}
      <form onSubmit={savePassword} className="space-y-4 border-t pt-6">
        <div>
          <h3 className="text-sm font-semibold text-card-foreground">Change your password</h3>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="acc-current">Current password</Label>
            <div className="relative">
              <KeyRound className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="acc-current" type="password" className="pl-9" autoComplete="current-password"
                value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="acc-new">New password</Label>
            <Input
              id="acc-new" type="password" autoComplete="new-password"
              value={password} onChange={(e) => setPassword(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">At least 8 characters.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="acc-confirm">Confirm new password</Label>
            <Input
              id="acc-confirm" type="password" autoComplete="new-password"
              value={confirmation} onChange={(e) => setConfirmation(e.target.value)}
              // Said while they are typing, not after they press the button —
              // by then it is a rejection rather than a hint.
              className={cn(confirmation && password !== confirmation && "border-destructive")}
            />
            {confirmation && password !== confirmation && (
              <p className="text-xs text-destructive">These two do not match yet.</p>
            )}
          </div>
        </div>

        <Button
          type="submit"
          disabled={savingPassword || !currentPassword || !password || password !== confirmation}
        >
          {savingPassword
            ? <><Loader2 className="h-4 w-4 animate-spin" /> Changing…</>
            : "Change password"}
        </Button>
      </form>
    </div>
  );
}

export default AccountSettingsForm;
