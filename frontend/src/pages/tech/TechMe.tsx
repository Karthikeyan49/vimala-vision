import { LogOut, MapPin } from "lucide-react";
import {
  TechCard, TechHeading, TechPortalScreen, TechPrimaryAction,
} from "@/components/TechPortalScreen";
import { AccountSettingsForm } from "@/components/AccountSettingsForm";
import { SignedInDevices } from "@/components/SignedInDevices";
import { useAuth } from "@/contexts/AuthContext";

/**
 * Me — the technician's own account.
 *
 * ## What this screen is now
 *
 * Everything about the person, and nothing about the day. Attendance moved to
 * its own tab: starting and ending a shift happens twice a day with a clock
 * attached, and filing it behind a settings screen made the portal's most-used
 * action its least reachable one.
 *
 * What is left is the account itself — the hubs somebody is posted to, their
 * email, phone and password — and it is shown DIRECTLY here rather than behind
 * a "My login" button. That button existed on the reasoning that account
 * settings are opened roughly never and should not sit on top of the working
 * day. With the working day gone from this screen, there is no day left to sit
 * on top of: the button was a tap that led to a page with the same title as the
 * button, which is a tap that buys nothing.
 */
export default function TechMe() {
  const { logout, userName, hubNames } = useAuth();

  return (
    <TechPortalScreen className="space-y-6">
      <TechHeading
        title={userName || "Me"}
        subtitle={hubNames.length > 1
          ? `${hubNames.length} areas · Field Technician`
          : hubNames[0] ? `${hubNames[0]} · Field Technician` : "Field Technician"}
      />

      {/*
        * Where this technician is posted — all of it.
        *
        * The header has room for "Walajah +2 more" and no more, so this is the
        * one place the other two are actually named. A technician mapped to
        * three hubs takes jobs from all three; being told on every screen that
        * they belong to one made the other two look like somebody else's work.
        */}
      {hubNames.length > 0 && (
        <TechCard
          title={hubNames.length === 1 ? "My area" : `My areas · ${hubNames.length}`}
          hint={hubNames.length === 1
            ? "Where you are posted"
            : "Jobs from any of these reach you"}
        >
          <div className="divide-y">
            {hubNames.map((hub, i) => (
              <div key={hub} className="flex items-center gap-3 p-4">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <MapPin className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1 text-sm font-medium text-card-foreground break-words">
                  {hub}
                </span>
                {/* The first is the one the header names and the one the office
                    means by "their hub". */}
                {i === 0 && hubNames.length > 1 && (
                  <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                    Main
                  </span>
                )}
              </div>
            ))}
          </div>
        </TechCard>
      )}

      {/* The same component the office shell renders, so the rules cannot
          differ between the two: role stays an HR fact in both. */}
      <TechCard title="My login">
        <div className="p-4">
          <AccountSettingsForm />
        </div>
      </TechCard>

      <TechCard title="Signed-in devices">
        <div className="p-4">
          <SignedInDevices />
        </div>
      </TechCard>

      <TechPrimaryAction variant="outline" onClick={logout} icon={LogOut}>
        Sign out
      </TechPrimaryAction>
    </TechPortalScreen>
  );
}
