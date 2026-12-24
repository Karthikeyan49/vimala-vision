import { PageHeader } from "@/components/PageHeader";
import { RecordDetailPage } from "@/components/RecordDetailPage";
import { SectionCard } from "@/components/SectionCard";
import { AccountSettingsForm } from "@/components/AccountSettingsForm";
import { SignedInDevices } from "@/components/SignedInDevices";

/**
 * My Profile — the office shell's view of your own login.
 *
 * Reached from the avatar menu rather than the sidebar: this is not one of the
 * modules the owner grants, it is the account you are already signed in with,
 * and everybody has exactly one. It is deliberately outside the permission map
 * for the same reason — a person with no modules at all still has a password to
 * change.
 *
 * The form itself lives in AccountSettingsForm, which the technician portal
 * renders too. Two shells, one set of rules.
 */
export default function MyProfile() {
  return (
    <RecordDetailPage>
      <PageHeader
        title="My Profile"
        subtitle="Change your password and see where you are signed in."
      />
      <SectionCard title="Account">
        <AccountSettingsForm />
      </SectionCard>
      <SectionCard title="Signed-in devices">
        <SignedInDevices />
      </SectionCard>
    </RecordDetailPage>
  );
}
