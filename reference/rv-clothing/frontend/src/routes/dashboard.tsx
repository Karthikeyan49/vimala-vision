import { lazy } from "react";
import type { RouteDef } from "./types";

const Dashboard = lazy(() => import("@/pages/dashboard/Dashboard"));
const MyProfile = lazy(() => import("@/pages/account/MyProfile"));
const Contact = lazy(() => import("@/pages/account/Contact"));

export const routes: RouteDef[] = [
  { path: "/", element: Dashboard, permission: "dashboard.view" },
  { path: "/profile", element: MyProfile },
  { path: "/contact", element: Contact },
];
