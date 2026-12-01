// `npm run test:leadgencaller`
//
// Proves the Lead Gen Caller role and its role-scoped Zoom phone lines
// against the live database: a caller sees and dials only leads assigned to
// them, is held to the same compliance gate as everyone else, cannot read
// phone-line settings, billing-adjacent tables or anyone else's calls, and
// resolves its phone line campaign -> team -> role. Adding a line for this
// role changes nothing for agents. The existing Lead Gen role is untouched
// (npm run test:leadgen still proves it cannot dial).
//
// Runs in the throwaway "ZZ Signup Test Co" workspace; everything it creates
// is removed by id.

import { config } from "dotenv";
config({ path: ".env.local" });
config();
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { RealDatabase } from "@/lib/supabase/real-types";
import { DEMO_PASSWORD } from "@/lib/seed/personas";
import { createHash } from "node:crypto";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const svc = createClient<RealDatabase>(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } });

let failures = 0;
const check = (c: boolean, label: string, detail?: unknown) => {
  if (c) console.log(`  ok    ${label}`);
  else {
    console.error(`  FAIL  ${label}${detail !== undefined ? ` - ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
    failures++;
  }
};
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

async function signIn(email: string, password: string) {
  const c: SupabaseClient<RealDatabase> = createClient<RealDatabase>(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await c.auth.signInWithPassword({ email, password });
  if (error || !data.user) throw new Error(`sign-in ${email}: ${error?.message}`);
  return { c, id: data.user.id };
}

async function main() {
  const { data: zz } = await svc.from("profiles").select("id, workspace_id").like("email", "zz-signup-%").limit(1).single();
  if (!zz) throw new Error("ZZ Signup Test Co owner not found");
  const wsId = zz.workspace_id;
  const { data: ws } = await svc.from("workspaces").select("status, is_demo, require_screening").eq("id", wsId).single();
  if (!ws || ws.is_demo) throw new Error("expected a non-demo ZZ workspace");
  const original = { status: ws.status, require_screening: ws.require_screening ?? false };
  await svc.from("workspaces").update({ status: "active", require_screening: false }).eq("id", wsId);

  const tag = `lgc-${Date.now()}`;
  const stamp = String(Date.now()).slice(-6);
  const phone = (n: number) => `+447700${`9${stamp.slice(0, 3)}${String(n).padStart(2, "0")}`}`;
  const created = { users: [] as string[], campaigns: [] as string[], leads: [] as string[], clients: [] as string[], supp: [] as string[], lines: [] as string[] };

  try {
    const mkUser = async (role: "lead_gen_caller" | "agent" | "ops_manager" | "qa_analyst") => {
      const email = `${tag}-${role}-${created.users.length}@leadcallient.demo`;
      const { data: u, error } = await svc.auth.admin.createUser({ email, password: DEMO_PASSWORD, email_confirm: true });
      if (error || !u.user) throw new Error(`temp ${role}: ${error?.message}`);
      created.users.push(u.user.id);
      const { error: pe } = await svc.from("profiles").insert({ id: u.user.id, workspace_id: wsId, email, full_name: `Proof ${role}`, role, must_change_password: false });
      if (pe) throw new Error(`temp ${role} profile: ${pe.message}`);
      return signIn(email, DEMO_PASSWORD);
    };
    const callerA = await mkUser("lead_gen_caller");
    const callerB = await mkUser("lead_gen_caller");
    const agent = await mkUser("agent");
    const mgr = await mkUser("ops_manager");
    const qa = await mkUser("qa_analyst");

    const { data: client } = await svc.from("clients").insert({ workspace_id: wsId, name: `${tag} client` }).select("id").single();
    created.clients.push(client!.id);
    const mkCampaign = async (name: string) => {
      const { data, error } = await svc
        .from("campaigns")
        .insert({ workspace_id: wsId, client_id: client!.id, name, country: "GB", timezone: "Europe/London", status: "active", max_attempts: 3, cooling_off_hours: 24 })
        .select("id")
        .single();
      if (error || !data) throw new Error(`campaign: ${error?.message}`);
      created.campaigns.push(data.id);
      for (const u of [callerA, callerB, agent]) await svc.from("campaign_assignments").insert({ workspace_id: wsId, campaign_id: data.id, user_id: u.id });
      return data.id;
    };
    const camp = await mkCampaign(`${tag} main`);
    const campOther = await mkCampaign(`${tag} other`);

    const mkLead = async (n: number, over: Record<string, unknown> = {}) => {
      const { data, error } = await svc
        .from("leads")
        .insert({ workspace_id: wsId, campaign_id: camp, phone_e164: phone(n), full_name: `${tag} lead ${n}`, source: "proof", screening_status: "passed", screened_at: new Date().toISOString(), ...over })
        .select("id")
        .single();
      if (error || !data) throw new Error(`lead ${n}: ${error?.message}`);
      created.leads.push(data.id);
      return data.id;
    };
    const mine = await mkLead(1, { assigned_to: callerA.id });
    const mine2 = await mkLead(2, { assigned_to: callerA.id });
    const theirs = await mkLead(3, { assigned_to: callerB.id });
    const unassigned = await mkLead(4);
    const suppNum = phone(5);
    const suppressed = await mkLead(5, { assigned_to: callerA.id });
    const { data: sp } = await svc.from("suppression_list").insert({ workspace_id: wsId, phone_hash: sha(suppNum), reason: "proof" }).select("id").single();
    if (sp) created.supp.push(sp.id);
    const agentsOwn = await mkLead(6, { assigned_to: agent.id });

    console.log("\n1. Visibility: a caller sees only their own assigned leads");
    const seen = await callerA.c.from("leads").select("id").in("id", created.leads);
    const seenIds = new Set((seen.data ?? []).map((r) => r.id));
    check(seenIds.has(mine) && seenIds.has(mine2) && seenIds.has(suppressed), "sees leads assigned to them");
    check(!seenIds.has(theirs) && !seenIds.has(unassigned) && !seenIds.has(agentsOwn), "does not see another caller's, an agent's or an unassigned lead");

    console.log("\n2. Phone line: none yet, then role -> team -> campaign resolution");
    const noLine = await callerA.c.rpc("has_phone_line");
    check(noLine.data === false, "no phone line before an admin sets one up", noLine.error?.message);
    const none = await callerA.c.rpc("resolve_phone_connection", { p_campaign_id: camp });
    check((none.data ?? []).length === 0, "nothing resolves without a line");

    const addLine = async (name: string, extra: Record<string, unknown>) => {
      const { data, error } = await mgr.c
        .from("zoom_phone_connections")
        .insert({ workspace_id: wsId, name, role: "lead_gen_caller", caller_ids: ["+442071838750", "+442071838751"], default_caller_id: "+442071838750", ...extra })
        .select("id")
        .single();
      if (error || !data) throw new Error(`line ${name}: ${error?.message}`);
      created.lines.push(data.id);
      return data.id;
    };
    const roleLine = await addLine(`${tag} role line`, {});
    const r1 = await callerA.c.rpc("resolve_phone_connection", { p_campaign_id: camp });
    check(r1.data?.[0]?.scope === "role" && r1.data?.[0]?.connection_id === roleLine, "the role-wide line applies", r1.data);
    const campLine = await addLine(`${tag} campaign line`, { campaign_id: camp, default_caller_id: "+442071838751" });
    const r2 = await callerA.c.rpc("resolve_phone_connection", { p_campaign_id: camp });
    check(r2.data?.[0]?.scope === "campaign" && r2.data?.[0]?.connection_id === campLine, "a campaign line beats the role line for that campaign", r2.data);
    const r3 = await callerA.c.rpc("resolve_phone_connection", { p_campaign_id: campOther });
    check(r3.data?.[0]?.scope === "role", "another campaign still gets the role line", r3.data);
    const dup = await mgr.c.from("zoom_phone_connections").insert({ workspace_id: wsId, name: "dup", role: "lead_gen_caller", campaign_id: camp, caller_ids: [] });
    check(!!dup.error, "two lines for the same role + campaign are refused", dup.error?.message);
    const badId = await mgr.c.from("zoom_phone_connections").insert({ workspace_id: wsId, name: "bad", role: "lead_gen_caller", team_id: null, campaign_id: campOther, caller_ids: ["07700 900123"] });
    check(!!badId.error, "a caller ID that isn't E.164 is refused", badId.error?.message);
    const agentLine = await agent.c.rpc("resolve_phone_connection", { p_campaign_id: camp });
    check((agentLine.data ?? []).length === 0, "an agent gets no role line: agents dial as before");

    console.log("\n3. The compliance gate applies to the caller");
    const okClaim = await callerA.c.rpc("claim_lead_for_call", { p_lead_id: mine });
    check(!okClaim.error, "claims a lead assigned to them", okClaim.error?.message);
    const theirsTry = await callerA.c.rpc("claim_lead_for_call", { p_lead_id: theirs });
    check(!!theirsTry.error && /Not assigned|Assigned to another/i.test(theirsTry.error.message), "cannot claim another caller's lead", theirsTry.error?.message);
    const unTry = await callerA.c.rpc("claim_lead_for_call", { p_lead_id: unassigned });
    check(!!unTry.error, "cannot claim an unassigned lead", unTry.error?.message);
    const suppTry = await callerA.c.rpc("claim_lead_for_call", { p_lead_id: suppressed });
    check(!!suppTry.error, "a suppressed number cannot be dialled", suppTry.error?.message);
    const reason = await callerA.c.rpc("lead_dial_block_reason", { p_lead_id: suppressed, p_agent_id: callerA.id });
    check(typeof reason.data === "string" && /suppression/i.test(reason.data), "the reason is shown, not silent", reason.data);
    // The agent's own flow is unchanged.
    const agentClaim = await agent.c.rpc("claim_lead_for_call", { p_lead_id: agentsOwn });
    check(!agentClaim.error, "an agent still claims their own lead", agentClaim.error?.message);
    // Lead gen (the finder role) still cannot.
    // (covered by npm run test:leadgen)

    console.log("\n4. Logging the call: outcome, attempt, history");
    const rec = await callerA.c.rpc("record_call_attempt", { p_lead_id: mine, p_disposition_code: "no_answer", p_notes: "proof" });
    check(!rec.error, "records an outcome", rec.error?.message);
    const { data: after } = await svc.from("leads").select("attempts, claimed_by").eq("id", mine).single();
    check(after?.attempts === 1 && after?.claimed_by === null, "the attempt counts and the claim is released", after);
    const own = await callerA.c.from("calls").select("id").eq("lead_id", mine);
    check((own.data ?? []).length === 1, "the call is on the lead's history for its agent");
    const others = await callerB.c.from("calls").select("id").eq("lead_id", mine);
    check((others.data ?? []).length === 0, "another caller cannot read it");

    console.log("\n5. What a caller cannot see or change");
    const lines = await callerA.c.from("zoom_phone_connections").select("id");
    check((lines.data ?? []).length === 0, "phone-line settings are hidden from callers");
    const creds = await callerA.c.from("zoom_credentials").select("workspace_id");
    check((creds.data ?? []).length === 0, "Zoom credentials are hidden");
    const supIns = await callerA.c.from("suppression_list").insert({ workspace_id: wsId, phone_hash: sha("x"), reason: "no" });
    check(!!supIns.error, "cannot write to the suppression list directly", supIns.error?.message);
    const health = await callerA.c.rpc("phone_connection_health");
    check(!!health.error, "phone-line health is for managers only", health.error?.message);
    const selfRole = await callerA.c.from("profiles").update({ role: "super_admin" }).eq("id", callerA.id);
    const { data: still } = await svc.from("profiles").select("role").eq("id", callerA.id).single();
    check(still?.role === "lead_gen_caller", "cannot promote themselves", selfRole.error?.message);
    const qaCall = await qa.c.rpc("report_phone_status", { p_status: "ready" });
    check(!qaCall.error, "QA's heartbeat is accepted (it has a dial pad)");

    console.log("\n6. Health: the dial pad reports, admins see it");
    const hb = await callerA.c.rpc("report_phone_status", { p_status: "sign-in" });
    check(!hb.error, "a caller's dial pad can report its state", hb.error?.message);
    const h1 = await mgr.c.rpc("phone_connection_health");
    const mineH = (h1.data ?? []).find((h) => h.connection_id === roleLine);
    check(!!mineH && mineH.agents_total >= 2 && mineH.agents_sign_in >= 1 && mineH.agents_ready === 0, "admin sees sign-in expired for the role line", mineH);
    await callerA.c.rpc("report_phone_status", { p_status: "ready" });
    const h2 = await mgr.c.rpc("phone_connection_health");
    check((h2.data ?? []).find((h) => h.connection_id === roleLine)?.agents_ready === 1, "and connected once the dial pad is ready");
    const bad = await callerA.c.rpc("report_phone_status", { p_status: "hacked" });
    check(!!bad.error, "an unknown status is refused", bad.error?.message);
    void mine2;
  } finally {
    console.log("\n[cleanup]");
    try {
      if (created.lines.length) await svc.from("zoom_phone_connections").delete().in("id", created.lines);
      await svc.from("zoom_phone_connections").delete().in("campaign_id", created.campaigns.length ? created.campaigns : ["00000000-0000-0000-0000-000000000000"]);
      if (created.users.length) await svc.from("zoom_phone_agent_sessions").delete().in("profile_id", created.users);
      if (created.leads.length) {
        await svc.from("calls").delete().in("lead_id", created.leads);
        await svc.from("callbacks").delete().in("lead_id", created.leads);
        await svc.from("lead_stage_events").delete().in("lead_id", created.leads);
        await svc.from("leads").delete().in("id", created.leads);
      }
      if (created.campaigns.length) {
        await svc.from("campaign_assignments").delete().in("campaign_id", created.campaigns);
        await svc.from("campaigns").delete().in("id", created.campaigns);
      }
      if (created.clients.length) await svc.from("clients").delete().in("id", created.clients);
      if (created.supp.length) await svc.from("suppression_list").delete().in("id", created.supp);
      if (created.users.length) await svc.from("profiles").delete().in("id", created.users);
      for (const u of created.users) await svc.auth.admin.deleteUser(u);
      await svc.from("workspaces").update(original).eq("id", wsId);
      console.log("  ZZ workspace restored");
    } catch (e) {
      console.error("  cleanup problem:", e);
    }
  }
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll Lead Gen Caller checks passed.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
