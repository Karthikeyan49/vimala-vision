import { CalendarCheck, House, IndianRupee, Package, UserRound } from "lucide-react";

/** The technician's app: five tabs at the bottom. */
export const PHONE_TABS = [
  { path: "/tech", label: "Today", icon: House },
  { path: "/tech/collect", label: "Collect", icon: IndianRupee },
  { path: "/tech/materials", label: "Materials", icon: Package },
  { path: "/tech/attendance", label: "Attendance", icon: CalendarCheck },
  { path: "/tech/me", label: "Me", icon: UserRound },
] as const;
export const isPhoneTab = (pathname: string) => PHONE_TABS.some((t) => t.path === pathname.replace(/\/$/, ""));
