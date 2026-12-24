import { useState } from "react";
import { useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { KeyRound, Loader2, UserRound } from "lucide-react";
import { toast } from "sonner";
import { PageHead } from "@/components/erp/PageHead";
import { RecordDetailPage } from "@/components/RecordDetailPage";
import { Panel } from "@/components/erp/Panel";
import { DetailFieldGrid } from "@/components/DetailFieldGrid";
import { InlineField } from "@/components/InlineField";
import { Field } from "@/components/raymond/Field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { errorMessage, fieldErrorsOf } from "@/lib/api/client";
import { formatPhone } from "@/lib/phone";
import { cn } from "@/lib/utils";

/** Mirrors User::passwordProblem() on the server — no rule here the API does not also apply. */
function passwordProblem(value: string): string | null {
  if (value.length < 8) return "Password must be at least 8 characters";
  if (value.length > 128) return "Password is too long";
  if (!/[A-Za-z]/.test(value) || !/\d/.test(value)) return "Password must contain letters and numbers";
  return null;
}

const EMPTY = { current: "", next: "", confirm: "" };

/** Your own login — on the detail skin. */
export default function MyProfile() {
  const { user, changePassword } = useAuth();
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const { markClean } = useUnsavedChanges(Object.values(form).some(Boolean), "profile-password");

  const set = (key: keyof typeof EMPTY, value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => ({ ...e, [key]: "" }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const next: Record<string, string> = {};
    if (!form.current) next.current = "Enter your current password";
    const problem = passwordProblem(form.next);
    if (problem) next.next = problem;
    if (form.confirm !== form.next) next.confirm = "The two new passwords do not match";
    setErrors(next);
    if (Object.values(next).some(Boolean)) return;

    setSaving(true);
    try {
      await changePassword(form.current, form.next);
      markClean();
      setForm(EMPTY);
      toast.success("Password changed. Other devices have been signed out.");
    } catch (error) {
      const fields = fieldErrorsOf(error);
      setErrors({ current: fields.current_password ?? "", next: fields.new_password ?? "" });
      toast.error(errorMessage(error, "Could not change the password"));
    } finally {
      setSaving(false);
    }
  };

  const inputClass = (key: string) => cn(errors[key] && "border-destructive focus-visible:ring-destructive");

  return (
    <RecordDetailPage>
      <PageHead title="My Profile" subtitle="Your sign-in details and password" />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-start">
        <Panel icon={UserRound} title="Account" className="lg:col-span-2">
          <DetailFieldGrid cols={2}>
            <InlineField label="Name" value={user?.name} />
            <InlineField label="Role" value={user?.role_label} />
            <InlineField label="Email" value={user?.email} />
            <InlineField label="Mobile" value={formatPhone(user?.phone)} />
            <InlineField label="Locations" value={user?.all_locations ? "All locations" : (user?.locations ?? []).map((l) => l.name).join(", ")} />
          </DetailFieldGrid>
        </Panel>

        <Panel icon={KeyRound} title="Change password" subtitle="Signs you out on every other device">
          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <Field label="Current password" required error={errors.current}>
              <Input
                type="password"
                autoComplete="current-password"
                value={form.current}
                onChange={(e) => set("current", e.target.value)}
                className={inputClass("current")}
              />
            </Field>
            <Field
              label="New password"
              required
              hint="At least 8 characters, with letters and numbers."
              error={errors.next}
            >
              <Input
                type="password"
                autoComplete="new-password"
                value={form.next}
                onChange={(e) => set("next", e.target.value)}
                className={inputClass("next")}
              />
            </Field>
            <Field label="Repeat new password" required error={errors.confirm}>
              <Input
                type="password"
                autoComplete="new-password"
                value={form.confirm}
                onChange={(e) => set("confirm", e.target.value)}
                className={inputClass("confirm")}
              />
            </Field>
            <Button type="submit" disabled={saving}>
              {saving ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" /> Saving…
                </>
              ) : (
                "Change password"
              )}
            </Button>
          </form>
        </Panel>
      </div>
    </RecordDetailPage>
  );
}
