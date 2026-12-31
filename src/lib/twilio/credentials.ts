import "server-only";
import { createServiceClient } from "@/lib/supabase/service";

export interface TwilioCredentials {
  accountSid: string;
  authToken: string;
  apiKeySid: string | null;
  callerIdDefault: string | null;
}

// The only place outside the SQL functions that ever sees the decrypted auth
// token. Never log the return value.
export async function getTwilioCredentials(
  workspaceId: string,
  opts: { requireConnected?: boolean } = {},
): Promise<TwilioCredentials | null> {
  const admin = createServiceClient();
  const { data: row } = await admin
    .from("twilio_credentials")
    .select("account_sid, api_key_sid, caller_id_default, status")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (!row?.account_sid) return null;
  if ((opts.requireConnected ?? true) && row.status !== "connected") return null;
  const { data: authToken, error } = await admin.rpc("get_twilio_auth_token", { p_workspace_id: workspaceId });
  if (error || !authToken) return null;
  return { accountSid: row.account_sid, authToken, apiKeySid: row.api_key_sid, callerIdDefault: row.caller_id_default };
}

// The API key pair that signs the browser's access tokens: a separate secret,
// so it can be revoked without changing the account's auth token.
export async function getTwilioApiKey(workspaceId: string): Promise<{ accountSid: string; keySid: string; keySecret: string } | null> {
  const admin = createServiceClient();
  const { data: row } = await admin
    .from("twilio_credentials")
    .select("account_sid, api_key_sid, status")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (!row?.account_sid || !row.api_key_sid || row.status !== "connected") return null;
  const { data: secret, error } = await admin.rpc("get_twilio_api_key_secret", { p_workspace_id: workspaceId });
  if (error || !secret) return null;
  return { accountSid: row.account_sid, keySid: row.api_key_sid, keySecret: secret };
}

// Twilio only allows letters, digits and underscores in a voice identity, so
// the profile id's dashes become underscores.
export function clientIdentity(profileId: string): string {
  return profileId.replace(/-/g, "_");
}
