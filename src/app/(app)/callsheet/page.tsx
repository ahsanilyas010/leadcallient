import type { Metadata } from "next";
import { requireRole } from "@/lib/auth/current-profile";
import { listDispositions } from "@/lib/actions/dial-workspace";
import { loadCallSheet, loadCallSheetCampaigns } from "@/lib/actions/callsheet";
import { createRealClient } from "@/lib/supabase/real";
import { CallSheetBoard } from "./callsheet-board";

export const metadata: Metadata = { title: "Call sheet" };

// A campaign id, or "none" for the leads that belong to no campaign.
const CAMPAIGN_PARAM = /^(none|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

// Everything a caller works from in one board: one column per campaign, cards
// grouped by urgency. Dialing from a card goes through the same compliance gate
// as the dial queue (claim_lead_for_call, migration 104). ?campaign=<id> (or
// "none") narrows the board to one campaign and loads all of its leads.
export default async function CallSheetPage({ searchParams }: { searchParams: Promise<{ campaign?: string | string[] }> }) {
  const profile = await requireRole(["agent", "team_lead", "super_admin", "ops_manager"]);
  const sp = await searchParams;
  const campaign = typeof sp.campaign === "string" && CAMPAIGN_PARAM.test(sp.campaign) ? sp.campaign : "";
  const supabase = await createRealClient();
  const [sheet, campaigns, dispositions, { data: templates }] = await Promise.all([
    loadCallSheet(campaign),
    loadCallSheetCampaigns(),
    listDispositions(),
    supabase.from("email_templates").select("id, name").eq("workspace_id", profile.workspace_id).eq("approved", true).order("name"),
  ]);

  if (sheet.error) {
    return (
      <div className="p-6">
        <p role="alert" className="rounded-lg bg-danger-tint px-4 py-3 text-sm text-danger">
          {sheet.error}
        </p>
      </div>
    );
  }

  return (
    <CallSheetBoard
      initialItems={sheet.items}
      total={sheet.total}
      campaign={campaign}
      campaignOptions={campaigns}
      dispositions={dispositions}
      timezone={profile.timezone}
      emailTemplates={templates ?? []}
    />
  );
}
