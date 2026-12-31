"use server";

import { z } from "zod";
import { requireProfile } from "@/lib/auth/current-profile";
import { createRealClient } from "@/lib/supabase/real";
import { getTwilioCredentials } from "@/lib/twilio/credentials";
import { signedRecordingUrl, storeRecording } from "@/lib/twilio/recordings";

// The roles that review calls on the Quality screen.
const REVIEW_ROLES = ["super_admin", "ops_manager", "qa_analyst"];
const LINK_SECONDS = 15 * 60;

// A short-lived link to one call's recording. If the file is still at Twilio
// (the copy failed when the call ended), it is fetched now.
export async function getRecordingLink(callId: string): Promise<{ url?: string; error?: string }> {
  if (!z.string().uuid().safeParse(callId).success) return { error: "Invalid call." };
  const profile = await requireProfile();
  if (!REVIEW_ROLES.includes(profile.role)) return { error: "Only QA and admins can listen to recordings." };

  // Read as the signed-in user, so row level security decides which calls they may see.
  const supabase = await createRealClient();
  const { data: call } = await supabase
    .from("calls")
    .select("id, workspace_id, provider, recording_sid, recording_path")
    .eq("id", callId)
    .eq("workspace_id", profile.workspace_id)
    .maybeSingle();
  if (!call) return { error: "Call not found." };

  let path = call.recording_path?.replace(/^call-recordings\//, "") ?? null;
  if (!path) {
    if (call.provider !== "twilio" || !call.recording_sid) return { error: "This call has no recording." };
    const creds = await getTwilioCredentials(profile.workspace_id);
    if (!creds) return { error: "This recording is still at Twilio, and Twilio isn't connected." };
    const stored = await storeRecording(call, creds);
    if ("error" in stored) return { error: stored.error };
    path = stored.path;
  }
  if (!path.startsWith(`${profile.workspace_id}/`)) return { error: "Recording not found." };
  const url = await signedRecordingUrl(path, LINK_SECONDS);
  return url ? { url } : { error: "Could not open the recording. Try again." };
}
