import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeftRight, Lock, LogOut, Mail, MapPin, Phone, Store, Moon, Sun } from "lucide-react";
import { useTheme } from "@/lib/theme";
import { toast } from "sonner";
import { Avatar, Chips, HeroAvatar, HeroBar, List, Row } from "@/components/mobile/Mobile";
import { FormDialog } from "@/components/erp/FormDialog";
import { useDiscardConfirm } from "@/components/UnsavedChangesGuard";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/contexts/AuthContext";
import { formatDate } from "@/lib/format";
import { useStallHome } from "./StallHome";

/** Stall phone app — Me: active stall counter, signed-in staff details, password and sign out. */
export default function StallMe() {
  const { theme, toggle: toggleTheme } = useTheme();
  const navigate = useNavigate();
  const { user, logout, changePassword, can } = useAuth();
  const { stall, stalls, pickStall } = useStallHome();
  const [changingPwd, setChangingPwd] = useState(false);
  const [currentPwd, setCurrentPwd] = useState("");
  const [newPwd, setNewPwd] = useState("");
  const [confirmPwd, setConfirmPwd] = useState("");
  const confirmDiscard = useDiscardConfirm();

  const handleLogout = () => {
    confirmDiscard(() => { void logout().then(() => { toast.success("Signed out"); navigate("/login"); }); });
  };

  const handleChangePwd = async () => {
    if (newPwd !== confirmPwd) {
      throw new Error("The new passwords do not match");
    }
    if (newPwd.length < 8) {
      throw new Error("Password must be at least 8 characters");
    }
      await changePassword(currentPwd, newPwd);
      toast.success("Password changed");
      setChangingPwd(false);
      setCurrentPwd("");
      setNewPwd("");
      setConfirmPwd("");
  };

  if (!user) return null;

  return (
    <div className="space-y-5">
      <HeroBar
        eyebrow={user.role_label ?? user.role}
        title={user.name}
        place={stall ? `${stall.location_name} · ${stall.school_name}` : "RV Stall"}
        right={<HeroAvatar name={user.name} />}
      />

      {stalls.length > 1 && stall && (
        <Chips
          value={String(stall.location_id)}
          onChange={(v) => pickStall(Number(v))}
          options={stalls.map((s) => ({ value: String(s.location_id), label: `${s.school_name} (${s.event_no})` }))}
        />
      )}

      <List title="Active stall">
        <Row
          avatar={<Avatar icon={Store} tone="primary" />}
          title={stall ? stall.location_name : "No live stall"}
          meta={stall?.event_no}
          sub={
            stall
              ? `${stall.school_name} · ${formatDate(stall.open_date)}${stall.close_date ? ` – ${formatDate(stall.close_date)}` : ""}`
              : "Open a stall in the ERP to start"
          }
        />
        <Row avatar={<Avatar icon={MapPin} tone="sky" />} title={user.all_locations ? "All locations" : (user.locations ?? []).map((l) => l.name).join(", ") || "Assigned stall"} sub="Your location access" />
      </List>

      <List title="My contact">
        <Row avatar={<Avatar icon={Phone} tone="muted" />} title={user.phone || "Not set"} sub="Mobile" />
        <Row avatar={<Avatar icon={Mail} tone="muted" />} title={user.email || "Not set"} sub="Email" />
      </List>

      <List title="Account">
        {can(["schools.view", "stalls.manage"]) && (
          <Row
            to="/schools/stalls"
            avatar={<Avatar icon={ArrowLeftRight} tone="violet" />}
            title="Switch to ERP Stalls"
            sub="Check the stock and close the stall"
          />
        )}
        <Row onClick={toggleTheme} avatar={<Avatar icon={theme === "dark" ? Sun : Moon} tone="muted" />} title={theme === "dark" ? "Light mode" : "Dark mode"} sub="On this phone" />
        <Row onClick={() => setChangingPwd(true)} avatar={<Avatar icon={Lock} tone="muted" />} title="Change password" />
        <Row
          onClick={() => void handleLogout()}
          avatar={<Avatar icon={LogOut} tone="danger" />}
          title={<span className="text-destructive">Sign out</span>}
        />
      </List>

      <p className="pt-2 text-center text-xs text-muted-foreground">RV Clothing · Stall App</p>

      <FormDialog open={changingPwd} onOpenChange={(open) => { setChangingPwd(open); if (!open) { setCurrentPwd(""); setNewPwd(""); setConfirmPwd(""); } }} title="Change password" size="sm" onSubmit={handleChangePwd}>
            <div>
              <Label htmlFor="pw-now">Current password</Label>
              <Input id="pw-now" type="password" className="h-12" value={currentPwd} onChange={(e) => setCurrentPwd(e.target.value)} required />
            </div>
            <div>
              <Label htmlFor="pw-new">New password</Label>
              <Input id="pw-new" type="password" className="h-12" value={newPwd} onChange={(e) => setNewPwd(e.target.value)} required minLength={8} />
            </div>
            <div>
              <Label htmlFor="pw-again">New password again</Label>
              <Input id="pw-again" type="password" className="h-12" value={confirmPwd} onChange={(e) => setConfirmPwd(e.target.value)} required />
            </div>
      </FormDialog>
    </div>
  );
}
