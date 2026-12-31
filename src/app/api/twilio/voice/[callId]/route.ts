import { createServiceClient } from "@/lib/supabase/service";
import { isTerminal } from "@/lib/zoom-phone/call-state";
import { applyAgentEvent } from "@/lib/twilio/call-events";
import { applyToCall, loadTwilioCall } from "@/lib/twilio/calls";
import { dialLeadTwiml, hangUpTwiml } from "@/lib/twilio/twiml";
import { verifyTwilioWebhook, xml } from "@/lib/twilio/webhook";

// Twilio asks for this once the agent's browser has picked up. The number and
// caller ID come from our own call row, never from the request.
export async function POST(request: Request, { params }: { params: Promise<{ callId: string }> }) {
  const { callId } = await params;
  const hook = await verifyTwilioWebhook(request, callId);
  if (hook instanceof Response) return hook;

  const callSid = hook.params.get("CallSid") ?? "";
  await applyToCall(callId, (row) => applyAgentEvent(row, { callSid, callStatus: "in-progress" }));
  const call = await loadTwilioCall(callId);

  // Only the leg we created, only while the call is still wanted, and only
  // once: a repeated request must not ring the lead a second time.
  if (!call || call.provider_call_sid !== callSid || isTerminal(call.status) || call.lead_call_sid) return xml(hangUpTwiml());
  if (!call.to_number || !call.from_number) return xml(hangUpTwiml("This call could not be connected."));

  const { data: campaign } = call.campaign_id
    ? await createServiceClient().from("campaigns").select("recording_enabled").eq("id", call.campaign_id).maybeSingle()
    : { data: null };
  return xml(dialLeadTwiml({ callId, to: call.to_number, callerId: call.from_number, record: campaign?.recording_enabled === true }));
}
