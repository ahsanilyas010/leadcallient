"use server";

import { revalidatePath } from "next/cache";
import twilio from "twilio";
import { z } from "zod";
import { requireRole } from "@/lib/auth/current-profile";
import { createServiceClient } from "@/lib/supabase/service";
import { getCurrentWorkspace } from "@/lib/workspace/current";
import { phoneChoiceAvailable, phoneProviderOf } from "@/lib/calling/provider";
import { canPlaceCalls } from "@/lib/twilio/caller-id";
import { getTwilioApiKey, getTwilioCredentials } from "@/lib/twilio/credentials";
import { pendingRecordingCount } from "@/lib/twilio/recordings";

export interface TwilioSettingsState {
  error?: string;
  ok?: boolean;
  message?: string;
  // Disconnecting would lose this many recordings; ask again before doing it.
  recordingsAtRisk?: number;
}

type TwilioClient = ReturnType<typeof twilio>;

const NOT_READY = "The database update for Twilio (migration 130) has not been applied yet.";
const KEY_NAME = "LeadCallient browser phone";

const schema = z.object({
  account_sid: z
    .string()
    .trim()
    .regex(/^AC[0-9a-f]{32}$/i, "The Account SID starts with AC and has 34 characters."),
  auth_token: z
    .string()
    .trim()
    .regex(/^[0-9a-f]{32}$/i, "The Auth Token has 32 letters and numbers. Copy it again from the Twilio console."),
});

async function manager() {
  const profile = await requireRole(["super_admin", "ops_manager"]);
  const workspace = await getCurrentWorkspace();
  return { workspaceId: profile.workspace_id, workspace, ready: phoneChoiceAvailable(workspace) };
}

function refresh() {
  // The layout decides which phone to show, so everything is refreshed.
  revalidatePath("/", "layout");
}

async function checkAccount(client: TwilioClient, accountSid: string): Promise<{ error?: string; trial?: boolean }> {
  try {
    const account = await client.api.v2010.accounts(accountSid).fetch();
    if (account.status !== "active") return { error: "This Twilio account is not active. Check it in the Twilio console." };
    return { trial: account.type === "Trial" };
  } catch (e) {
    const status = (e as { status?: number }).status;
    return {
      error:
        status === 401 || status === 403 || status === 404
          ? "Twilio did not accept these details. Check the Account SID and Auth Token."
          : "Could not reach Twilio. Try again in a minute.",
    };
  }
}

// Brings the list of owned numbers up to date and keeps the default caller ID
// pointing at one of them.
async function syncNumbers(workspaceId: string, client: TwilioClient): Promise<{ error?: string; count: number }> {
  const admin = createServiceClient();
  let owned: Awaited<ReturnType<TwilioClient["incomingPhoneNumbers"]["list"]>>;
  try {
    owned = await client.incomingPhoneNumbers.list({ limit: 1000 });
  } catch {
    return { error: "Connected, but Twilio did not return your phone numbers. Try Sync numbers again.", count: 0 };
  }
  const rows = owned.map((n) => ({
    workspace_id: workspaceId,
    phone_number: n.phoneNumber,
    friendly_name: n.friendlyName || null,
    capabilities: { voice: n.capabilities?.voice !== false },
    synced_at: new Date().toISOString(),
  }));
  const failed = { error: "Could not save your phone numbers. Try again.", count: 0 };
  if (rows.length > 0) {
    const { error } = await admin.from("twilio_numbers").upsert(rows, { onConflict: "workspace_id,phone_number" });
    if (error) return failed;
  }
  const keep = new Set(rows.map((r) => r.phone_number));
  const { data: saved, error: readErr } = await admin.from("twilio_numbers").select("id, phone_number").eq("workspace_id", workspaceId);
  if (readErr) return failed;
  const gone = saved.filter((n) => !keep.has(n.phone_number)).map((n) => n.id);
  if (gone.length > 0) {
    const { error } = await admin.from("twilio_numbers").delete().in("id", gone);
    if (error) return failed;
  }

  const usable = rows.filter(canPlaceCalls);
  const { data: cred } = await admin.from("twilio_credentials").select("caller_id_default").eq("workspace_id", workspaceId).maybeSingle();
  if (!usable.some((n) => n.phone_number === cred?.caller_id_default)) {
    const { error } = await admin
      .from("twilio_credentials")
      .update({ caller_id_default: usable[0]?.phone_number ?? null })
      .eq("workspace_id", workspaceId);
    if (error) return failed;
  }
  return { count: usable.length };
}

// The key that signs the browser's passes. Kept if Twilio still knows it.
async function ensureApiKey(workspaceId: string, client: TwilioClient): Promise<{ error?: string }> {
  const current = await getTwilioApiKey(workspaceId);
  if (current) {
    try {
      await client.keys(current.keySid).fetch();
      return {};
    } catch (e) {
      if ((e as { status?: number }).status !== 404) return { error: "Could not check the Twilio API key. Try again in a minute." };
    }
  }
  try {
    const key = await client.newKeys.create({ friendlyName: KEY_NAME });
    const { error } = await createServiceClient().rpc("set_twilio_api_key", {
      p_workspace_id: workspaceId,
      p_api_key_sid: key.sid,
      p_api_key_secret: key.secret,
    });
    if (!error) return {};
    await client.keys(key.sid).remove();
  } catch {
    // Same message either way.
  }
  return { error: "Connected, but the key for the browser phone could not be created. Press Verify and sync to try again." };
}

async function setUp(workspaceId: string, client: TwilioClient, trial: boolean | undefined): Promise<TwilioSettingsState> {
  const admin = createServiceClient();
  const { error } = await admin
    .from("twilio_credentials")
    .update({ status: "connected", verified_at: new Date().toISOString(), last_error: null })
    .eq("workspace_id", workspaceId);
  if (error) return { error: "Could not save the connection. Try again." };

  const numbers = await syncNumbers(workspaceId, client);
  const key = await ensureApiKey(workspaceId, client);
  const problem = numbers.error ?? key.error;
  if (problem) {
    await admin.from("twilio_credentials").update({ last_error: problem }).eq("workspace_id", workspaceId);
    return { error: problem };
  }
  const count = numbers.count;
  return {
    ok: true,
    message:
      (count === 0
        ? "Connected, but this account has no phone number that can make calls. Buy one in Twilio, then press Verify and sync."
        : `Connected. ${count} number${count === 1 ? "" : "s"} found.`) +
      (trial ? " This is a Twilio trial account: it can only call numbers you have verified in Twilio." : ""),
  };
}

export async function saveTwilioCredentials(_prev: TwilioSettingsState, formData: FormData): Promise<TwilioSettingsState> {
  const { workspaceId, ready } = await manager();
  if (!ready) return { error: NOT_READY };
  const parsed = schema.safeParse({ account_sid: formData.get("account_sid"), auth_token: formData.get("auth_token") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const { account_sid: accountSid, auth_token: authToken } = parsed.data;

  // Checked before anything is saved, so a typo can't break a working connection.
  const client = twilio(accountSid, authToken);
  const check = await checkAccount(client, accountSid);
  if (check.error) return { error: check.error };

  const admin = createServiceClient();
  const { data: before } = await admin.from("twilio_credentials").select("account_sid").eq("workspace_id", workspaceId).maybeSingle();
  const switching = Boolean(before?.account_sid && before.account_sid !== accountSid);
  if (switching) {
    return { error: "A different Twilio account is connected. Disconnect it first, then connect this one." };
  }
  const { error } = await admin.rpc("set_twilio_credentials", { p_workspace_id: workspaceId, p_account_sid: accountSid, p_auth_token: authToken });
  if (error) return { error: "Could not save the credentials." };

  const result = await setUp(workspaceId, client, check.trial);
  refresh();
  return result;
}

export async function syncTwilio(): Promise<TwilioSettingsState> {
  const { workspaceId, ready } = await manager();
  if (!ready) return { error: NOT_READY };
  const creds = await getTwilioCredentials(workspaceId, { requireConnected: false });
  if (!creds) return { error: "No Twilio credentials saved." };
  const client = twilio(creds.accountSid, creds.authToken);
  const check = await checkAccount(client, creds.accountSid);
  let result: TwilioSettingsState;
  if (check.error) {
    // Being unable to reach Twilio for a moment must not stop calling, so the
    // status is left alone; the message says what is wrong.
    await createServiceClient().from("twilio_credentials").update({ last_error: check.error }).eq("workspace_id", workspaceId);
    result = { error: check.error };
  } else {
    result = await setUp(workspaceId, client, check.trial);
  }
  refresh();
  return result;
}

export async function setTwilioCallerId(phoneNumber: string): Promise<TwilioSettingsState> {
  const { workspaceId, ready } = await manager();
  if (!ready) return { error: NOT_READY };
  const admin = createServiceClient();
  const { data: number } = await admin
    .from("twilio_numbers")
    .select("phone_number, capabilities")
    .eq("workspace_id", workspaceId)
    .eq("phone_number", String(phoneNumber))
    .maybeSingle();
  if (!number || !canPlaceCalls(number)) return { error: "Choose one of your Twilio numbers that can make calls." };
  const { error } = await admin.from("twilio_credentials").update({ caller_id_default: number.phone_number }).eq("workspace_id", workspaceId);
  if (error) return { error: "Could not save the caller ID." };
  refresh();
  return { ok: true, message: "Default caller ID saved." };
}

export async function setPhoneProvider(provider: string): Promise<TwilioSettingsState> {
  const { workspaceId, workspace, ready } = await manager();
  if (!ready) return { error: NOT_READY };
  if (provider !== "zoom" && provider !== "twilio") return { error: "Choose Zoom Phone or Twilio." };
  if (provider === phoneProviderOf(workspace)) return { ok: true, message: "No change." };
  if (provider === "twilio") {
    const [creds, key] = await Promise.all([getTwilioCredentials(workspaceId), getTwilioApiKey(workspaceId)]);
    if (!creds || !key) return { error: "Connect Twilio first." };
    if (!creds.callerIdDefault) return { error: "Choose a default caller ID first." };
  }
  const { error } = await createServiceClient().from("workspaces").update({ phone_provider: provider }).eq("id", workspaceId);
  if (error) return { error: "Could not change the phone system." };
  refresh();
  return { ok: true, message: `Your team now calls through ${provider === "twilio" ? "Twilio" : "Zoom Phone"}. Anyone already signed in should reload the page.` };
}

export async function disconnectTwilio(evenWithRecordings = false): Promise<TwilioSettingsState> {
  const { workspaceId, ready } = await manager();
  if (!ready) return { error: NOT_READY };
  if (evenWithRecordings !== true) {
    const waiting = await pendingRecordingCount(workspaceId);
    if (waiting > 0) return { recordingsAtRisk: waiting };
  }
  const creds = await getTwilioCredentials(workspaceId, { requireConnected: false });
  const { error } = await createServiceClient().rpc("clear_twilio_credentials", { p_workspace_id: workspaceId });
  if (error) return { error: "Could not disconnect." };
  let message = "Twilio disconnected. Your team calls through Zoom Phone again.";
  if (creds?.apiKeySid) {
    try {
      await twilio(creds.accountSid, creds.authToken).keys(creds.apiKeySid).remove();
    } catch {
      message += ` The API key "${KEY_NAME}" could not be removed, so delete it in the Twilio console.`;
    }
  }
  refresh();
  return { ok: true, message };
}
