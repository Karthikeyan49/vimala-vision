import { lazy } from "react";
import type { RouteDef } from "./types";

const AiChatPage = lazy(() => import("@/pages/intelligence/AiChatPage"));
const AiInsightsPage = lazy(() => import("@/pages/intelligence/AiInsightsPage"));
const AiSettingsPage = lazy(() => import("@/pages/intelligence/AiSettingsPage"));

/** intelligence module routes — see docs/IMPLEMENTATION-PLAN.md. Pages are lazy: `lazy(() => import("@/pages/intelligence/Page"))`. */
export const routes: RouteDef[] = [
  {
    path: "/intelligence/chat",
    element: AiChatPage,
    hub: "intelligence",
    permission: "ai.use",
  },
  {
    path: "/intelligence/insights",
    element: AiInsightsPage,
    hub: "intelligence",
    permission: ["ai.use", "reports.view"],
  },
  {
    path: "/intelligence/settings",
    element: AiSettingsPage,
    hub: "intelligence",
    permission: "ai.manage",
  },
];
