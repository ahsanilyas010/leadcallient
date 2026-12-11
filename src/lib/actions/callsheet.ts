"use server";

import { z } from "zod";
import { parsePhoneNumberFromString } from "libphonenumber-js";
import { requireRealProfile } from "@/lib/auth/current-profile";
import { createRealClient } from "@/lib/supabase/real";
import type { SheetItem } from "@/lib/callsheet/derive";

const SHEET_ROLES = ["super_admin", "ops_manager", "team_lead", "agent"];

// Rows loaded for the overview (shared between the caller's campaigns) and for
// one picked campaign.
const SHEET_LIMIT = 300;
const CAMPAIGN_LIMIT = 500;

// What the campaign picker sends: a campaign id, "none" for leads that belong
// to no campaign, or nothing for the overview of every campaign.
const NO_CAMPAIGN = "none";
function parseCampaign(campaign: string | null | undefined): string | null {
  if (!campaign) return null;
  if (campaign === NO_CAMPAIGN) return NO_CAMPAIGN;
  return z.string().uuid().safeParse(campaign).success ? campaign : null;
}

// PostgREST's "no function matches these arguments": the database is still on
// the call_sheet() from before the campaign picker (migration 123).
const NO_SUCH_FUNCTION = "PGRST202";

// The board in one RPC (call_sheet, migrations 105 and 123). RLS applies.
// With no campaign it is the overview: the most urgent rows of every campaign.
// With a campaign it is that campaign's rows only.
export async function loadCallSheet(campaign?: string | null): Promise<{ error?: string; items: SheetItem[]; total: number }> {
  const profile = await requireRealProfile();
  if (!SHEET_ROLES.includes(profile.role)) return { error: "The call sheet isn't available for your role.", items: [], total: 0 };
  const supabase = await createRealClient();
  const picked = parseCampaign(campaign);
  let { data, error } = picked
    ? await supabase.rpc(
        "call_sheet",
        picked === NO_CAMPAIGN ? { p_limit: CAMPAIGN_LIMIT, p_no_campaign: true } : { p_limit: CAMPAIGN_LIMIT, p_campaign_id: picked },
      )
    : await supabase.rpc("call_sheet", { p_limit: SHEET_LIMIT });
  let narrowedHere = false;
  if (picked && error?.code === NO_SUCH_FUNCTION) {
    // Older database: load the overview and narrow it here, as the board did before.
    ({ data, error } = await supabase.rpc("call_sheet", { p_limit: SHEET_LIMIT }));
    narrowedHere = true;
  }
  if (error) return { error: error.message, items: [], total: 0 };
  const all = data ?? [];
  const rows = narrowedHere ? all.filter((r) => (r.campaign_id ?? NO_CAMPAIGN) === picked) : all;
  const items: SheetItem[] = rows.map((r) => ({
    ...r,
    phone_display: r.phone_e164 ? (parsePhoneNumberFromString(r.phone_e164)?.formatInternational() ?? r.phone_e164) : null,
  }));
  return { items, total: narrowedHere ? items.length : Number(rows[0]?.total_count ?? 0) };
}

export interface SheetCampaign {
  // The campaign id, or "none" for leads that belong to no campaign.
  id: string;
  name: string;
  // Rows the caller can see in it, whether or not they are loaded.
  count: number;
}

// The caller's campaigns with their row counts, for the picker (migration
// 123). Empty when the database does not have the function yet; the board then
// lists the campaigns of the rows it has loaded.
export async function loadCallSheetCampaigns(): Promise<SheetCampaign[]> {
  const profile = await requireRealProfile();
  if (!SHEET_ROLES.includes(profile.role)) return [];
  const supabase = await createRealClient();
  const { data, error } = await supabase.rpc("call_sheet_campaigns");
  if (error || !data) return [];
  return data.map((r) => ({
    id: r.campaign_id ?? NO_CAMPAIGN,
    name: r.campaign_name ?? "No campaign",
    count: Number(r.item_count ?? 0),
  }));
}

export interface ClaimResult {
  error?: string;
  ok?: boolean;
}

// First step of dialing from a card: take the lead through the same compliance
// gate as the dial queue (claim_lead_for_call re-checks every rule under a row
// lock and either claims the lead for the caller or raises the reason).
export async function claimLeadForCall(leadId: string): Promise<ClaimResult> {
  if (!z.string().uuid().safeParse(leadId).success) return { error: "Invalid lead." };
  const profile = await requireRealProfile();
  if (!SHEET_ROLES.includes(profile.role)) return { error: "Only dialing staff can place calls." };
  const supabase = await createRealClient();
  const { error } = await supabase.rpc("claim_lead_for_call", { p_lead_id: leadId });
  if (error) return { error: error.message };
  return { ok: true };
}

// Fresh dialability for one card (after an outcome is logged or a field edit).
export async function leadBlockReason(leadId: string): Promise<{ error?: string; reason: string | null }> {
  if (!z.string().uuid().safeParse(leadId).success) return { error: "Invalid lead.", reason: null };
  const profile = await requireRealProfile();
  const supabase = await createRealClient();
  const { data, error } = await supabase.rpc("lead_dial_block_reason", { p_lead_id: leadId, p_agent_id: profile.id });
  if (error) return { error: error.message, reason: null };
  return { reason: data ?? null };
}
