import { applyAgentEvent } from "@/lib/twilio/call-events";
import { applyToCall } from "@/lib/twilio/calls";
import { verifyTwilioWebhook } from "@/lib/twilio/webhook";

// Progress of the agent's leg. See src/lib/twilio/call-events.ts for the rules.
export async function POST(request: Request, { params }: { params: Promise<{ callId: string }> }) {
  const { callId } = await params;
  const hook = await verifyTwilioWebhook(request, callId);
  if (hook instanceof Response) return hook;

  const callSid = hook.params.get("CallSid");
  const callStatus = hook.params.get("CallStatus");
  if (!callSid || !callStatus) return new Response(null, { status: 204 });

  const { ok } = await applyToCall(callId, (row) => applyAgentEvent(row, { callSid, callStatus }));
  return new Response(null, { status: ok ? 204 : 500 });
}
