import { after } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { RECORDING_SID, storeRecording } from "@/lib/twilio/recordings";
import { verifyTwilioWebhook } from "@/lib/twilio/webhook";

export const maxDuration = 60;

// A recording is ready. Note its id first, answer Twilio, then copy the file.
// If the copy fails the file stays at Twilio and is fetched when someone who
// may review the call opens it (src/lib/actions/recordings.ts).
export async function POST(request: Request, { params }: { params: Promise<{ callId: string }> }) {
  const { callId } = await params;
  const hook = await verifyTwilioWebhook(request, callId);
  if (hook instanceof Response) return hook;

  const { call, creds } = hook;
  const sid = hook.params.get("RecordingSid") ?? "";
  if (hook.params.get("RecordingStatus") !== "completed" || !RECORDING_SID.test(sid)) return new Response(null, { status: 204 });
  if (call.provider_call_sid && hook.params.get("CallSid") !== call.provider_call_sid) return new Response("Forbidden", { status: 403 });
  if (call.recording_path) return new Response(null, { status: 204 });

  const { error } = await createServiceClient().from("calls").update({ recording_sid: sid }).eq("id", call.id).is("recording_path", null);
  if (error) return new Response(null, { status: 500 });

  after(async () => {
    await storeRecording({ ...call, recording_sid: sid }, creds);
  });
  return new Response(null, { status: 204 });
}
