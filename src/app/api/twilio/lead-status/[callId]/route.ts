import { applyLeadEvent } from "@/lib/twilio/call-events";
import { applyToCall } from "@/lib/twilio/calls";
import { verifyTwilioWebhook } from "@/lib/twilio/webhook";

// Progress of the lead's leg. See src/lib/twilio/call-events.ts for the rules.
export async function POST(request: Request, { params }: { params: Promise<{ callId: string }> }) {
  const { callId } = await params;
  const hook = await verifyTwilioWebhook(request, callId);
  if (hook instanceof Response) return hook;

  const callSid = hook.params.get("CallSid");
  const callStatus = hook.params.get("CallStatus");
  if (!callSid || !callStatus) return new Response(null, { status: 204 });
  // The lead's leg must hang off the agent leg we created for this call.
  const parent = hook.params.get("ParentCallSid");
  if (hook.call.provider_call_sid && parent !== hook.call.provider_call_sid) return new Response("Forbidden", { status: 403 });

  const raw = hook.params.get("CallDuration");
  const durationSeconds = raw === null ? null : Number(raw);
  const { ok } = await applyToCall(callId, (row) => applyLeadEvent(row, { callSid, callStatus, durationSeconds }));
  return new Response(null, { status: ok ? 204 : 500 });
}
