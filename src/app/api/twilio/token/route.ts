import { NextResponse } from "next/server";
import twilio from "twilio";
import { createRealClient } from "@/lib/supabase/real";
import { accessFromRow } from "@/lib/workspace/access";
import { isLocked } from "@/lib/access";
import { phoneProviderOf } from "@/lib/calling/provider";
import { clientIdentity, getTwilioApiKey } from "@/lib/twilio/credentials";

export const dynamic = "force-dynamic";

const STAFF_ROLES = ["super_admin", "ops_manager", "team_lead", "agent", "qa_analyst"];
const TTL_SECONDS = 3600;

const refuse = (error: string, status: number) => NextResponse.json({ error }, { status, headers: { "Cache-Control": "no-store" } });

// A one-hour pass for the signed-in agent's browser to ANSWER calls. It can't
// start any: every call is placed by startCall(), after the compliance checks.
// The middleware lets /api/twilio through (Twilio itself has no login), so this
// route checks the sign-in itself. The company comes from the session.
export async function GET() {
  const supabase = await createRealClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return refuse("Sign in again to use the phone.", 401);

  const { data: profile } = await supabase
    .from("profiles")
    .select("id, role, is_active, must_change_password, workspace_id")
    .eq("id", user.id)
    .maybeSingle();
  if (!profile?.is_active || profile.must_change_password) return refuse("Sign in again to use the phone.", 401);
  if (!STAFF_ROLES.includes(profile.role)) return refuse("Only staff can use the phone.", 403);

  const { data: workspace } = await supabase.from("workspaces").select("*").eq("id", profile.workspace_id).maybeSingle();
  if (!workspace) return refuse("Workspace not found.", 403);
  if (isLocked(accessFromRow(workspace)) || workspace.status === "suspended") return refuse("Calling is switched off for this workspace.", 403);
  if (phoneProviderOf(workspace) !== "twilio") return refuse("This workspace doesn't call through Twilio.", 409);

  const key = await getTwilioApiKey(workspace.id);
  if (!key) return refuse("Twilio isn't connected. Ask a manager to check Settings > Twilio.", 409);

  const { AccessToken } = twilio.jwt;
  const token = new AccessToken(key.accountSid, key.keySid, key.keySecret, { identity: clientIdentity(profile.id), ttl: TTL_SECONDS });
  token.addGrant(new AccessToken.VoiceGrant({ incomingAllow: true }));
  return NextResponse.json({ token: token.toJwt() }, { headers: { "Cache-Control": "no-store" } });
}
