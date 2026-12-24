import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ClipboardList, Factory, Lock, LogOut, Mail, MapPin, Phone, Moon, Sun } from "lucide-react";
import { useTheme } from "@/lib/theme";
import { toast } from "sonner";
import { Avatar, HeroAvatar, HeroBar, List, Row } from "@/components/mobile/Mobile";
import { FormDialog } from "@/components/erp/FormDialog";
import { useDiscardConfirm } from "@/components/UnsavedChangesGuard";
import { Field } from "@/components/raymond/Field";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import type { UnitSummary } from "./jobwork";

/** Unit phone app — Me: signed-in user, assigned unit, job cards shortcut, password and sign out. */
export default function UnitMe() {
  const { theme, toggle: toggleTheme } = useTheme();
  const navigate = useNavigate();
  const { user, logout, changePassword } = useAuth();
  const units = useFetch<UnitSummary[]>("/work-orders/unit-summary");
  const userUnit = user?.locations.find((l) => l.type === "unit") ?? user?.locations[0];
  const myUnit = (units.data ?? []).find((u) => u.id === userUnit?.id) ?? (units.data ?? [])[0];
  const [changingPwd, setChangingPwd] = useState(false);
  const [currentPwd, setCurrentPwd] = useState("");
  const [newPwd, setNewPwd] = useState("");
  const [confirmPwd, setConfirmPwd] = useState("");
  const confirmDiscard = useDiscardConfirm();

  if (!user) return null;
  const roleLabel = user.role_label || (user.role === "job_worker" ? "Job worker" : user.role.replace(/_/g, " "));
  const unitName = myUnit?.name ?? userUnit?.name ?? "Production unit";
  const unitCode = myUnit?.code ?? userUnit?.code ?? null;

  const handleLogout = () => {
    confirmDiscard(() => { void logout().then(() => { toast.success("Signed out"); navigate("/login"); }); });
  };

  const handleChangePwd = async () => {
    if (newPwd !== confirmPwd) throw new Error("The new passwords do not match");
    if (newPwd.length < 6) throw new Error("Password must be at least 6 characters");
      await changePassword(currentPwd, newPwd);
      toast.success("Password changed");
      setChangingPwd(false);
      setCurrentPwd("");
      setNewPwd("");
      setConfirmPwd("");
  };

  return (
    <div className="space-y-5">
      <HeroBar eyebrow={roleLabel} title={user.name} place={unitName} right={<HeroAvatar name={user.name} />} />

      <List title="My unit">
        <Row avatar={<Avatar icon={Factory} tone="primary" />} title={unitName} sub={myUnit?.worker_name ? `Job work · ${myUnit.worker_name}` : "Assigned unit"} />
        {myUnit && (
          <Row to="/unit-app/jobs" avatar={<Avatar icon={ClipboardList} tone="violet" />} title={`${myUnit.open_cards} open work cards`} sub={`${myUnit.pending_pcs} pcs pending · ${myUnit.overdue_cards} overdue`} />
        )}
        <Row avatar={<Avatar icon={Phone} tone="muted" />} title={user.phone || "Not set"} sub="Phone" />
        <Row avatar={<Avatar icon={Mail} tone="muted" />} title={user.email || "Not set"} sub="Email" />
        {unitCode && <Row avatar={<Avatar icon={MapPin} tone="muted" />} title={unitCode} sub="Unit code" />}
      </List>

      <List title="Account">
        <Row onClick={toggleTheme} avatar={<Avatar icon={theme === "dark" ? Sun : Moon} tone="muted" />} title={theme === "dark" ? "Light mode" : "Dark mode"} sub="On this phone" />
        <Row onClick={() => setChangingPwd(true)} avatar={<Avatar icon={Lock} tone="muted" />} title="Change password" />
        <Row onClick={handleLogout} avatar={<Avatar icon={LogOut} tone="danger" />} title={<span className="text-destructive">Sign out</span>} />
      </List>

      <p className="pt-2 text-center text-xs text-muted-foreground">RV Clothing © {new Date().getFullYear()}</p>

      <FormDialog open={changingPwd} onOpenChange={(open) => { setChangingPwd(open); if (!open) { setCurrentPwd(""); setNewPwd(""); setConfirmPwd(""); } }} title="Change password" size="sm" onSubmit={handleChangePwd}>
            <Field label="Current password" required><Input type="password" className="h-12" value={currentPwd} onChange={(e) => setCurrentPwd(e.target.value)} required /></Field>
            <Field label="New password" required><Input type="password" className="h-12" value={newPwd} onChange={(e) => setNewPwd(e.target.value)} required minLength={6} /></Field>
            <Field label="New password again" required><Input type="password" className="h-12" value={confirmPwd} onChange={(e) => setConfirmPwd(e.target.value)} required /></Field>
      </FormDialog>
    </div>
  );
}
