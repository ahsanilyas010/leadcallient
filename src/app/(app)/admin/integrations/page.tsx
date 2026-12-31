import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireProfile } from "@/lib/auth/current-profile";
import { getCurrentWorkspace } from "@/lib/workspace/current";
import { createRealClient } from "@/lib/supabase/real";
import { stripeConfigured } from "@/lib/billing/stripe";
import { fmtSeats } from "@/lib/plan";
import { listWorkspaceIntegrations } from "@/lib/integrations/store";
import { listApiKeys } from "@/lib/mcp/store";
import { phoneProviderOf } from "@/lib/calling/provider";
import { IntegrationsHub } from "./integrations-hub";

export const metadata: Metadata = { title: "Integrations" };

// Live status only: reads real database state (Vault-backed integrations,
// webhook tokens, delivery log, Zoom credentials) and server env config.
export default async function IntegrationsPage() {
  const profile = await requireProfile();
  if (!["super_admin", "ops_manager", "data_manager"].includes(profile.role)) {
    redirect("/start");
  }

  const isManager = profile.role === "super_admin" || profile.role === "ops_manager";
  const workspace = await getCurrentWorkspace();
  const supabase = await createRealClient();
  const ws = workspace.id;

  const [
    { rows: integrations, migrationPending },
    { data: campaigns },
    { data: tokenRow },
    { data: events },
    { data: zoom },
    { count: templateCount },
    apiKeys,
    { data: twilioCred },
  ] = await Promise.all([
    listWorkspaceIntegrations(ws),
    supabase.from("campaigns").select("id, name, code").eq("workspace_id", ws).neq("status", "archived").order("name"),
    supabase.from("lead_intake_tokens").select("token_prefix, last_used_at").eq("workspace_id", ws).maybeSingle(),
    supabase
      .from("lead_intake_events")
      .select("id, received_at, source, http_status, outcome, phone_last4, error, campaign_id")
      .eq("workspace_id", ws)
      .order("received_at", { ascending: false })
      .limit(20),
    isManager
      ? supabase.from("zoom_credentials").select("status, verified_at, last_error").eq("workspace_id", ws).maybeSingle()
      : Promise.resolve({ data: null }),
    supabase.from("email_templates").select("id", { count: "exact", head: true }).eq("workspace_id", ws),
    isManager ? listApiKeys(ws).catch(() => ({ rows: [], migrationPending: false })) : Promise.resolve({ rows: [], migrationPending: false }),
    isManager
      ? supabase.from("twilio_credentials").select("account_sid, status, last_error").eq("workspace_id", ws).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  const campaignName = new Map((campaigns ?? []).map((c) => [c.id, c.name]));

  return (
    <IntegrationsHub
      isManager={isManager}
      migrationPending={migrationPending}
      integrations={integrations}
      campaigns={(campaigns ?? []).map((c) => ({ id: c.id, name: c.name, code: c.code }))}
      tokenPrefix={tokenRow?.token_prefix ?? null}
      tokenLastUsedAt={tokenRow?.last_used_at ?? null}
      recentEvents={(events ?? []).map((e) => ({
        id: e.id,
        received_at: e.received_at,
        source: e.source,
        http_status: e.http_status,
        outcome: e.outcome,
        phone_last4: e.phone_last4,
        error: e.error,
        campaign_name: e.campaign_id ? (campaignName.get(e.campaign_id) ?? null) : null,
      }))}
      twilio={{
        connected: Boolean(twilioCred?.account_sid) && twilioCred?.status === "connected",
        active: phoneProviderOf(workspace) === "twilio",
        lastError: twilioCred?.last_error ?? null,
      }}
      zoom={{
        connected: zoom?.status === "connected",
        status: zoom ? zoom.status : "Not connected",
        verifiedAt: zoom?.verified_at ?? null,
        lastError: zoom?.last_error ?? null,
      }}
      resend={{
        configured: Boolean(process.env.RESEND_API_KEY),
        fromEmail: process.env.RESEND_FROM_EMAIL || "onboarding@resend.dev (Resend test sender)",
        templateCount: templateCount ?? 0,
      }}
      apiKeys={apiKeys.rows.map((k) => ({
        id: k.id,
        name: k.name,
        key_prefix: k.key_prefix,
        created_at: k.created_at,
        last_used_at: k.last_used_at,
        revoked_at: k.revoked_at,
      }))}
      apiKeysMigrationPending={apiKeys.migrationPending}
      stripe={{
        configured: stripeConfigured(),
        plan: workspace.plan,
        billingStatus: workspace.billing_status,
        seatLabel: fmtSeats(workspace.seat_limit),
        hasSubscription: Boolean(workspace.stripe_subscription_id),
      }}
    />
  );
}
