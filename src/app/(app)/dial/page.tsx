import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireRealProfile } from "@/lib/auth/current-profile";
import { getCurrentWorkspace } from "@/lib/workspace/current";
import { listDispositions, getDueCallbacks, listMyDialCampaigns } from "@/lib/actions/dial-workspace";
import { DialWorkspaceClient } from "./dial-workspace-client";

export const metadata: Metadata = { title: "Dial workspace", robots: { index: false, follow: false } };

const STAFF_ROLES = ["super_admin", "ops_manager", "team_lead", "agent", "qa_analyst"];

// Real-workspace dial workspace — deliberately at its own path (not
// /workspace, which the pre-existing demo-store-backed dial screen still
// owns; see src/lib/supabase/server.ts's header comment for why that one
// is untouched). A real signed-up workspace's agents use this one, backed
// by the real compliance gate (next_lead_for_agent) and calls placed through
// Zoom Phone's Smart Embed. ?campaign=<id> keeps the queue to one of the
// caller's campaigns.
export default async function DialWorkspacePage({ searchParams }: { searchParams: Promise<{ campaign?: string | string[] }> }) {
  const profile = await requireRealProfile();
  if (!STAFF_ROLES.includes(profile.role)) redirect("/start");

  const [sp, dispositions, dueCallbacks, workspace, campaigns] = await Promise.all([
    searchParams,
    listDispositions(),
    getDueCallbacks(),
    getCurrentWorkspace(),
    listMyDialCampaigns(),
  ]);
  // Only a campaign the caller is on can be picked; anything else means all of them.
  const picked = typeof sp.campaign === "string" && campaigns.some((c) => c.id === sp.campaign) ? sp.campaign : "";

  return (
    <DialWorkspaceClient
      dispositions={dispositions}
      initialDueCallbacks={dueCallbacks}
      campaigns={campaigns}
      initialCampaignId={picked}
      isDemo={workspace.is_demo}
      screeningRequired={workspace.require_screening}
      canManage={profile.role === "super_admin" || profile.role === "ops_manager"}
    />
  );
}
