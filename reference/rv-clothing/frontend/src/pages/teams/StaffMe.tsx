import { useNavigate } from "react-router-dom";
import { Building2, Laptop, LogOut, ShieldCheck, UserRound, Users, Moon, Sun } from "lucide-react";
import { useTheme } from "@/lib/theme";
import { toast } from "sonner";
import { Avatar, HeroAvatar, HeroBar, List, Row } from "@/components/mobile/Mobile";
import { useAuth } from "@/contexts/AuthContext";
import { useFetch } from "@/hooks/useRecord";
import { humanise } from "@/lib/format";
import type { TodayData } from "./shared";
import { MyHr } from "./StaffHr";
import { MyDutyLocations } from "./DutyLocationPanel";
import { useDiscardConfirm } from "@/components/UnsavedChangesGuard";

/** Staff phone app — Me tab: who is signed in, their role, shop, supervisor, and sign out. */
export default function StaffMe() {
  const { theme, toggle: toggleTheme } = useTheme();
  const navigate = useNavigate();
  const confirmDiscard = useDiscardConfirm();
  const { user, role, can, logout } = useAuth();
  const canProfile = can(["attendance.mark", "leave.request", "checklists.do", "checklists.verify", "field.log", "leads.view", "tasks.do"]);
  const { data } = useFetch<{ me: TodayData["me"] }>(canProfile ? "/attendance/me" : null);

  const me = data?.me ?? null;
  const place = me?.location_name ?? user?.locations?.[0]?.name ?? "All locations";
  const roleLabel = me?.role_title ?? humanise(role);

  const handleSignOut = () => {
    confirmDiscard(() => { void logout().then(() => { toast.success("Signed out"); navigate("/login"); }); });
  };

  return (
    <div className="space-y-5">
      <HeroBar
        eyebrow="My account"
        title={me?.name ?? user?.name ?? "Staff"}
        place={place}
        right={<HeroAvatar name={me?.name ?? user?.name} />}
      />

      <List title="My work">
        <Row
          avatar={<Avatar icon={UserRound} tone="primary" />}
          title={roleLabel}
          sub={[me?.code ? `Staff code ${me.code}` : null, me?.department ? humanise(me.department) : null, user?.email].filter(Boolean).join(" · ")}
        />
        <Row
          avatar={<Avatar icon={Building2} tone="sky" />}
          title={place}
          sub="Assigned shop / work location"
        />
        {me?.supervisor_name && (
          <Row
            avatar={<Avatar icon={Users} tone="violet" />}
            title={me.supervisor_name}
            sub="Supervisor (verifies daily checklists)"
          />
        )}
        <Row
          avatar={<Avatar icon={ShieldCheck} tone="success" />}
          title={humanise(role)}
          sub="Access role"
        />
      </List>

      <MyHr />
      <MyDutyLocations />

      <List title="Account">
        {can("dashboard.view") && (
          <Row
            to="/"
            avatar={<Avatar icon={Laptop} tone="primary" />}
            title="Open desktop ERP"
            sub="Switch to the full dashboard view"
          />
        )}
        <Row onClick={toggleTheme} avatar={<Avatar icon={theme === "dark" ? Sun : Moon} tone="muted" />} title={theme === "dark" ? "Light mode" : "Dark mode"} sub="On this phone" />
        <Row
          onClick={() => void handleSignOut()}
          avatar={<Avatar icon={LogOut} tone="danger" />}
          title={<span className="text-destructive font-semibold">Sign out</span>}
        />
      </List>

      <p className="pt-2 text-center text-xs text-muted-foreground">
        RV Clothing © {new Date().getFullYear()}
      </p>
    </div>
  );
}
