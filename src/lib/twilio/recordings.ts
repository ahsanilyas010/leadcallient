import "server-only";
import twilio from "twilio";
import { createServiceClient } from "@/lib/supabase/service";
import { captureException } from "@/lib/error-tracking";
import { escapeLikePattern } from "@/lib/leads/intake-process";
import type { TwilioCredentials } from "./credentials";

const BUCKET = "call-recordings";
export const RECORDING_SID = /^RE[0-9a-f]{32}$/i;

function isGone(e: unknown): boolean {
  return (e as { status?: number } | null)?.status === 404;
}

// Copies one recording from Twilio into our private bucket, and only then
// deletes Twilio's copy. Safe to run again: until the copy is saved on the
// call, Twilio's file stays where it is.
export async function storeRecording(
  call: { id: string; workspace_id: string; recording_sid: string | null },
  creds: Pick<TwilioCredentials, "accountSid" | "authToken">,
): Promise<{ path: string } | { error: string }> {
  const sid = call.recording_sid;
  if (!sid || !RECORDING_SID.test(sid)) return { error: "This call has no recording." };
  try {
    // Built from ids we checked, never from an address in the request.
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${creds.accountSid}/Recordings/${sid}.mp3`, {
      headers: { Authorization: `Basic ${Buffer.from(`${creds.accountSid}:${creds.authToken}`).toString("base64")}` },
      cache: "no-store",
    });
    if (!res.ok) return { error: "Twilio did not return the recording. Try again in a minute." };
    const file = Buffer.from(await res.arrayBuffer());
    if (file.length === 0) return { error: "Twilio returned an empty recording. Try again in a minute." };

    const admin = createServiceClient();
    const path = `${call.workspace_id}/${call.id}.mp3`;
    const { error: upErr } = await admin.storage.from(BUCKET).upload(path, file, { contentType: "audio/mpeg", upsert: true });
    if (upErr) return { error: "The recording could not be saved. Try again in a minute." };
    const { data: saved, error: rowErr } = await admin
      .from("calls")
      .update({ recording_path: path })
      .eq("id", call.id)
      .eq("workspace_id", call.workspace_id)
      .select("id");
    if (rowErr) return { error: "The recording could not be saved. Try again in a minute." };
    if (!saved || saved.length === 0) {
      // The call was erased while we were copying: don't keep the file either.
      await admin.storage.from(BUCKET).remove([path]);
      return { error: "This call no longer exists." };
    }

    try {
      await twilio(creds.accountSid, creds.authToken).recordings(sid).remove();
    } catch (e) {
      // Our copy is safe; a leftover at Twilio only costs storage.
      if (!isGone(e)) captureException(new Error("Could not delete a copied Twilio recording"), { callId: call.id });
    }
    return { path };
  } catch {
    captureException(new Error("Could not copy a Twilio recording"), { callId: call.id });
    return { error: "The recording could not be fetched. Try again in a minute." };
  }
}

export async function signedRecordingUrl(path: string, seconds: number): Promise<string | null> {
  const { data } = await createServiceClient().storage.from(BUCKET).createSignedUrl(path, seconds);
  return data?.signedUrl ?? null;
}

// How many recordings exist only at Twilio.
export async function pendingRecordingCount(workspaceId: string): Promise<number> {
  const { count } = await createServiceClient()
    .from("calls")
    .select("id", { count: "exact", head: true })
    .eq("workspace_id", workspaceId)
    .not("recording_sid", "is", null)
    .is("recording_path", null);
  return count ?? 0;
}

// For an erasure request: removes any copy of this person's recordings still at
// Twilio. The caller must already have checked that the user may erase.
export async function removePersonRecordingsAtTwilio(
  workspaceId: string,
  person: { email: string | null; phoneHash: string | null },
  creds: Pick<TwilioCredentials, "accountSid" | "authToken">,
): Promise<{ ok: boolean }> {
  const admin = createServiceClient();
  const leadIds = new Set<string>();
  if (person.phoneHash) {
    const { data, error } = await admin.from("leads").select("id").eq("workspace_id", workspaceId).eq("phone_hash", person.phoneHash);
    if (error) return { ok: false };
    data.forEach((l) => leadIds.add(l.id));
  }
  if (person.email) {
    const { data, error } = await admin.from("leads").select("id").eq("workspace_id", workspaceId).ilike("email", escapeLikePattern(person.email));
    if (error) return { ok: false };
    data.forEach((l) => leadIds.add(l.id));
  }
  if (leadIds.size === 0) return { ok: true };
  const { data: calls, error } = await admin
    .from("calls")
    .select("recording_sid")
    .eq("workspace_id", workspaceId)
    .in("lead_id", [...leadIds])
    .not("recording_sid", "is", null);
  if (error) return { ok: false };
  const client = twilio(creds.accountSid, creds.authToken);
  for (const c of calls) {
    try {
      await client.recordings(c.recording_sid!).remove();
    } catch (e) {
      if (!isGone(e)) return { ok: false };
    }
  }
  return { ok: true };
}
