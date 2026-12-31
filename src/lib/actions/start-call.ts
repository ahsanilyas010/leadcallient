"use server";

import { z } from "zod";
import twilio from "twilio";
import { requireRealProfile } from "@/lib/auth/current-profile";
import { getCurrentWorkspace } from "@/lib/workspace/current";
import { accessFromRow } from "@/lib/workspace/access";
import { isLocked } from "@/lib/access";
import { createRealClient } from "@/lib/supabase/real";
import { createServiceClient } from "@/lib/supabase/service";
import { phoneProviderOf, type PhoneProvider } from "@/lib/calling/provider";
import { resolveCallerId } from "@/lib/twilio/caller-id";
import { applyAgentEvent, applyLeadEvent } from "@/lib/twilio/call-events";
import { applyToCall, loadTwilioCall } from "@/lib/twilio/calls";
import { clientIdentity, getTwilioCredentials, type TwilioCredentials } from "@/lib/twilio/credentials";
import { hookUrl } from "@/lib/twilio/webhook-url";
import { isTerminal } from "@/lib/zoom-phone/call-state";

const STAFF_ROLES = ["super_admin", "ops_manager", "team_lead", "agent", "qa_analyst"];

// How long the agent's own browser may ring before the attempt is given up.
const AGENT_RING_SECONDS = 20;

export interface StartCallResult {
  error?: string;
  callId?: string;
  number?: string;
  callerId?: string | null;
  // Twilio only: the leg that is about to ring this browser. The browser
  // answers this one and nothing else.
  legSid?: string;
}

// Preview dialing: the agent has already pulled this lead through
// next_lead_for_agent() or claim_lead_for_call() (the compliance gate), which
// claimed it for them. Every check here applies whichever phone system the
// company uses.
//   Zoom:   records the attempt and hands the browser the number to dial in
//           the Zoom Smart Embed; it never places a call itself.
//   Twilio: records the attempt, then rings the agent's browser. When that is
//           answered, /api/twilio/voice dials the lead.
export async function startCall(leadId: string, screenProvider?: PhoneProvider): Promise<StartCallResult> {
  const idOk = z.string().uuid().safeParse(leadId);
  if (!idOk.success) return { error: "Invalid lead." };

  const profile = await requireRealProfile();
  if (!STAFF_ROLES.includes(profile.role)) return { error: "Only staff can place calls." };

  const workspace = await getCurrentWorkspace();
  // Trial over and not approved yet: no dialing (the pages are locked too).
  if (isLocked(accessFromRow(workspace))) {
    return { error: "Your free trial has ended. Contact us to continue." };
  }
  // "A workspace with status suspended can log in but cannot dial."
  if (workspace.status === "suspended") {
    return { error: "This workspace is suspended. Contact support to resume calling." };
  }

  const provider = phoneProviderOf(workspace);
  // A manager switched the phone system while this screen was open.
  if (screenProvider && screenProvider !== provider) {
    return { error: "Your company's phone system was changed. Reload this page to keep calling." };
  }

  const supabase = await createRealClient();
  const { data: lead } = await supabase
    .from("leads")
    .select("id, campaign_id, claimed_by, phone_e164")
    .eq("id", leadId)
    .eq("workspace_id", workspace.id)
    .maybeSingle();
  if (!lead) return { error: "Lead not found." };
  if (lead.claimed_by !== profile.id) return { error: "This lead isn't claimed by you. Pull your next lead first." };
  if (!lead.phone_e164) return { error: "This lead has no phone number." };

  const { data: campaign } = lead.campaign_id
    ? await supabase.from("campaigns").select("caller_id").eq("id", lead.campaign_id).maybeSingle()
    : { data: null };
  let callerId = campaign?.caller_id || null;

  const admin = createServiceClient();
  let creds: TwilioCredentials | null = null;
  if (provider === "twilio") {
    creds = await getTwilioCredentials(workspace.id);
    if (!creds) return { error: "Twilio isn't connected. Ask a manager to check Settings > Twilio." };
    const { data: owned, error: ownedErr } = await admin.from("twilio_numbers").select("phone_number, capabilities").eq("workspace_id", workspace.id);
    if (ownedErr) return { error: "Could not check your caller ID. Try again." };
    const chosen = resolveCallerId({ campaignCallerId: callerId, defaultCallerId: creds.callerIdDefault, owned: owned ?? [] });
    if (!chosen.ok) return { error: chosen.error };
    callerId = chosen.callerId;
    if (await stillOnACall(workspace.id, profile.id, creds)) return { error: "You are still on a call. Hang up first." };
  }

  // A retry on the same lead supersedes any earlier attempt that never reached Zoom.
  await admin
    .from("calls")
    .update({ status: "canceled", ended_at: new Date().toISOString() })
    .eq("workspace_id", workspace.id)
    .eq("agent_id", profile.id)
    .eq("lead_id", leadId)
    .eq("status", "initiated")
    .is("zoom_call_id", null);

  const { data: call, error } = await admin
    .from("calls")
    .insert({
      workspace_id: workspace.id,
      lead_id: leadId,
      campaign_id: lead.campaign_id,
      agent_id: profile.id,
      provider,
      from_number: callerId,
      to_number: lead.phone_e164,
      status: "initiated",
    })
    .select("id")
    .single();
  if (error || !call) return { error: error?.message ?? "Could not record the call." };

  if (provider === "zoom" || !creds || !callerId) return { callId: call.id, number: lead.phone_e164, callerId };

  let legSid: string;
  try {
    const leg = await twilio(creds.accountSid, creds.authToken).calls.create({
      to: `client:${clientIdentity(profile.id)}`,
      from: callerId,
      url: hookUrl("voice", call.id),
      method: "POST",
      statusCallback: hookUrl("agent-status", call.id),
      statusCallbackMethod: "POST",
      statusCallbackEvent: ["initiated", "answered", "completed"],
      timeout: AGENT_RING_SECONDS,
    });
    legSid = leg.sid;
  } catch {
    // Twilio's own error can echo phone numbers, so it is neither shown nor logged.
    await admin.from("calls").update({ status: "failed", ended_at: new Date().toISOString() }).eq("id", call.id).eq("status", "initiated");
    return { error: "Twilio could not start the call. Ask a manager to check the Twilio account and its balance." };
  }
  // The first callback may already have saved it; this never overwrites.
  await applyToCall(call.id, (row) => applyAgentEvent(row, { callSid: legSid, callStatus: "initiated" }));
  return { callId: call.id, number: lead.phone_e164, callerId, legSid };
}

// Asks Twilio about one call whose final callback may never have come, and
// records what it says. Returns true if the call is still going on.
async function refreshFromTwilio(callId: string, creds: TwilioCredentials): Promise<boolean> {
  const row = await loadTwilioCall(callId);
  if (!row || isTerminal(row.status)) return false;
  const client = twilio(creds.accountSid, creds.authToken);
  const finished = ["completed", "busy", "no-answer", "failed", "canceled"];
  try {
    if (row.lead_call_sid) {
      const leg = await client.calls(row.lead_call_sid).fetch();
      await applyToCall(callId, (r) =>
        applyLeadEvent(r, { callSid: leg.sid, callStatus: leg.status, durationSeconds: leg.duration === null ? null : Number(leg.duration) }),
      );
      return !finished.includes(leg.status);
    }
    if (row.provider_call_sid) {
      // The lead's leg may exist without us having heard of it.
      const [child] = await client.calls.list({ parentCallSid: row.provider_call_sid, limit: 1 });
      if (child) {
        await applyToCall(callId, (r) =>
          applyLeadEvent(r, { callSid: child.sid, callStatus: child.status, durationSeconds: child.duration === null ? null : Number(child.duration) }),
        );
        return !finished.includes(child.status);
      }
      const leg = await client.calls(row.provider_call_sid).fetch();
      await applyToCall(callId, (r) => applyAgentEvent(r, { callSid: leg.sid, callStatus: leg.status }));
      return !finished.includes(leg.status);
    }
  } catch {
    // Twilio no longer knows the call, or can't be reached: don't block the agent.
  }
  return false;
}

// Also clears up calls left open by a lost callback, so they don't show the
// agent as "on a call" on the live floor.
async function stillOnACall(workspaceId: string, agentId: string, creds: TwilioCredentials): Promise<boolean> {
  const { data: open } = await createServiceClient()
    .from("calls")
    .select("id")
    .eq("workspace_id", workspaceId)
    .eq("agent_id", agentId)
    .eq("provider", "twilio")
    .in("status", ["initiated", "ringing", "in-progress"])
    .order("created_at", { ascending: false })
    .limit(3);
  const live = await Promise.all((open ?? []).map((c) => refreshFromTwilio(c.id, creds)));
  return live.some(Boolean);
}

async function myTwilioCall(callId: string) {
  if (!z.string().uuid().safeParse(callId).success) return null;
  const profile = await requireRealProfile();
  const { data } = await createServiceClient()
    .from("calls")
    .select("id, provider_call_sid")
    .eq("id", callId)
    .eq("workspace_id", profile.workspace_id)
    .eq("agent_id", profile.id)
    .eq("provider", "twilio")
    .maybeSingle();
  if (!data) return null;
  const creds = await getTwilioCredentials(profile.workspace_id);
  return creds ? { call: data, creds } : null;
}

// Hang up from the server: works even if the browser never got the call.
export async function hangUpTwilioCall(callId: string): Promise<{ error?: string }> {
  const mine = await myTwilioCall(callId);
  if (!mine?.call.provider_call_sid) return { error: "Call not found." };
  try {
    // Ending the agent's leg ends the lead's leg with it.
    await twilio(mine.creds.accountSid, mine.creds.authToken).calls(mine.call.provider_call_sid).update({ status: "completed" });
  } catch {
    // Already over.
  }
  return {};
}

// After the browser's side has ended: make sure the call row is closed too.
export async function settleTwilioCall(callId: string): Promise<{ error?: string }> {
  const mine = await myTwilioCall(callId);
  if (!mine) return { error: "Call not found." };
  await refreshFromTwilio(callId, mine.creds);
  return {};
}
