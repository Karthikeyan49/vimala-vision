import { lazy } from "react";
import type { RouteDef } from "./types";

const Messages = lazy(() => import("@/pages/messages/Messages"));
const Campaigns = lazy(() => import("@/pages/messages/Campaigns"));
const CampaignFormPage = lazy(() => import("@/pages/messages/CampaignFormPage"));

/** messages module routes (ST-03, TM-11) — WhatsApp / SMS outbox, provider settings, D12 consent prefs & segmented campaigns. */
const MessageDetailPage = lazy(() => import("@/pages/messages/MessageDetailPage"));

const CampaignDetailPage = lazy(() => import("@/pages/messages/CampaignDetailPage"));

export const routes: RouteDef[] = [
  { path: "/settings/messages", element: Messages, permission: "settings.manage", hub: "settings" },
  { path: "/settings/messages/:id", element: MessageDetailPage, permission: "settings.manage", hub: "settings" },
  { path: "/teams/campaigns", element: Campaigns, permission: ["campaigns.view", "campaigns.manage", "campaigns.approve"], hub: "teams" },
  { path: "/teams/campaigns/:id", element: CampaignDetailPage, permission: ["campaigns.view", "campaigns.manage", "campaigns.approve"], hub: "teams" },
  { path: "/teams/campaigns/new", element: CampaignFormPage, permission: "campaigns.manage", hub: "teams" },
  { path: "/teams/campaigns/:id/edit", element: CampaignFormPage, permission: "campaigns.manage", hub: "teams" },
];
