import { useEffect, useState } from "react";
import { Bell, LogOut } from "lucide-react";
import { toast } from "sonner";
import { AccountSettingsForm } from "@/components/AccountSettingsForm";
import { SignedInDevices } from "@/components/SignedInDevices";
import { BigButton, Block, HeroAvatar, HeroBar } from "@/components/mobile/Mobile";
import { useAuth } from "@/contexts/AuthContext";
import { confirmAction } from "@/lib/confirm";
import { askNotificationPermission, disableBackgroundPush, onPushStatus, refreshBackgroundPush, type PushStatus } from "@/lib/techNotify";
import { forgetPhone } from "./phoneData";

export default function PhoneMe({ waiting }: { waiting: number }) {
  const { logout, userName, hubNames } = useAuth();
  const [push, setPush] = useState<PushStatus | null>(null);
  useEffect(() => onPushStatus(setPush), []);
  const leave = async () => {
    if (waiting && !(await confirmAction({ title: `${waiting} job${waiting === 1 ? " is" : "s are"} not sent yet`, body: "They stay on this phone and are sent when you sign in here again.", confirmLabel: "Sign out", destructive: true }))) return;
    await disableBackgroundPush().catch(() => undefined); forgetPhone(); logout();
  };
  const turnOn = async () => { await askNotificationPermission(); const s = await refreshBackgroundPush(); if (s.state !== "active") toast.message(s.detail || "Notifications could not be switched on"); };
  return (
    <>
      <HeroBar title={userName || "Me"} eyebrow="Technician" place={hubNames.join(", ") || undefined} right={<HeroAvatar name={userName} />} />
      <div className="space-y-4 pb-4 pt-4">
        <Block title="Notifications" icon={Bell}><div className="space-y-3 px-4 pb-4">{push?.state === "active" ? <p className="text-sm text-success">On. New jobs ring on this phone.</p> : <><p className="text-sm text-muted-foreground">New jobs can ring on this phone.</p><BigButton variant="outline" onClick={() => void turnOn()}>Turn on</BigButton></>}</div></Block>
        <Block title="My login"><div className="p-4 pt-1"><AccountSettingsForm /></div></Block>
        <Block title="Signed-in phones and computers"><div className="p-4 pt-1"><SignedInDevices /></div></Block>
        <BigButton variant="outline" onClick={() => void leave()}><LogOut className="h-5 w-5" /> Sign out</BigButton>
      </div>
    </>
  );
}
