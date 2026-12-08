// `npm run import:callingcrm -- --workspace <company id> --file callingcrm-users.json [--include agent,ops_manager,super_admin] [--all] [--apply]`
//
// Step 2 of moving CallingCRM (leads.assorted.group) people into one
// LeadCallient company, so they can switch over with the login they already
// have. Step 1 is scripts/callingcrm-export.sql, which produces the JSON file.
//
// For each person it creates a LeadCallient login (Supabase Auth) and a
// profile in the given company, keeping:
//   email, full name, agent code, role, team (created by name if missing),
//   phone, time zone, joined date, active/inactive,
//   and the CallingCRM password (its bcrypt hash is copied as is, so the
//   person signs in with the same password and is not forced to change it).
// If a person has no usable hash they get a temporary password, printed at
// the end, and must change it at first sign-in.
//
// Accounts only: leads, calls, follow-ups and attendance stay in CallingCRM.
//
// Safe to re-run: someone whose email already has a profile in this company
// is skipped; an email that belongs to a different company is reported and
// skipped, never moved.
//
// Without --apply it is a dry run that prints the plan and writes nothing.
//
// --only a@x.com,b@y.com limits the run to those emails. Use it to import one
// person first and have them sign in, before importing everyone.
//
// With --apply it also writes callingcrm-user-map.json (CallingCRM user id ->
// LeadCallient user id, including people who were already in the company).
// The later data phases translate every person reference through that file.
//
// Env (.env.local): NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY of
// the LeadCallient project.

import { config } from "dotenv";
config({ path: ".env.local" });
config();
import { readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { RealDatabase } from "@/lib/supabase/real-types";

type LcRole = RealDatabase["public"]["Enums"]["app_role"];

interface SourceUser {
  id?: string;
  email: string;
  full_name: string;
  agent_code: string | null;
  role: string;
  team: string | null;
  phone: string | null;
  timezone: string | null;
  is_active: boolean;
  joined_on: string | null;
  must_change_password?: boolean;
  password_hash: string | null;
}

// CallingCRM role -> LeadCallient role. client_viewer needs a LeadCallient
// client record and demo_ops has no equivalent, so neither is imported.
const ROLE_MAP: Record<string, LcRole | null> = {
  super_admin: "super_admin",
  ops_manager: "ops_manager",
  team_lead: "team_lead",
  qa: "qa_analyst",
  agent: "agent",
  client_viewer: null,
  demo_ops: null,
  demo_agent: null,
};

// Logins that exist in CallingCRM only for testing.
const TEST_EMAIL = /@(mailinator\.com|example\.com)$/i;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

function tempPassword(): string {
  return `Lc-${randomBytes(6).toString("base64url")}9!`;
}

function isBcrypt(hash: string | null): hash is string {
  return !!hash && /^\$2[aby]\$\d{2}\$/.test(hash);
}

// LeadCallient rejects time zones Intl does not know (src/lib/timezones.ts).
function validTimezone(tz: string | null): string {
  if (tz) {
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone: tz });
      return tz;
    } catch {
      /* fall through */
    }
  }
  return "Asia/Karachi";
}

async function main() {
  const workspaceId = arg("workspace");
  const file = arg("file") ?? "callingcrm-users.json";
  const include = (arg("include") ?? "agent,ops_manager,super_admin").split(",").map((s) => s.trim());
  const all = flag("all"); // also inactive and test logins
  const apply = flag("apply");
  const only = (arg("only") ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  const mapFile = arg("map") ?? "callingcrm-user-map.json";
  if (!workspaceId) throw new Error("Pass --workspace <LeadCallient company id>.");

  const raw = JSON.parse(readFileSync(file, "utf8"));
  // Accept either the bare array or the SQL editor's [{ users: [...] }] shape.
  const source: SourceUser[] = Array.isArray(raw) && raw[0]?.users ? raw[0].users : Array.isArray(raw) ? raw : raw.users;
  if (!Array.isArray(source)) throw new Error(`${file} does not hold a list of users.`);

  const db: SupabaseClient<RealDatabase> = createClient<RealDatabase>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );

  const { data: ws, error: wsErr } = await db.from("workspaces").select("id, name, seat_limit").eq("id", workspaceId).maybeSingle();
  if (wsErr || !ws) throw new Error(`No LeadCallient company with id ${workspaceId}.`);
  console.log(`Company: ${ws.name} (${ws.id}), agent seats: ${ws.seat_limit}`);
  console.log(apply ? "Mode: APPLY (writing)\n" : "Mode: dry run (nothing is written; add --apply)\n");

  const { data: existing } = await db.from("profiles").select("id, email, agent_code, workspace_id, role, is_active");
  const byEmail = new Map((existing ?? []).map((p) => [p.email.toLowerCase(), p]));
  const codesHere = new Set((existing ?? []).filter((p) => p.workspace_id === ws.id && p.agent_code).map((p) => p.agent_code!));
  let activeAgents = (existing ?? []).filter((p) => p.workspace_id === ws.id && p.role === "agent" && p.is_active).length;

  const { data: teams } = await db.from("teams").select("id, name").eq("workspace_id", ws.id);
  const teamIds = new Map((teams ?? []).map((t) => [t.name.toLowerCase(), t.id]));

  const created: string[] = [];
  const temps: string[] = [];
  const skipped: string[] = [];
  // CallingCRM user id -> LeadCallient user id, for the later data phases.
  const idMap: Record<string, string> = {};

  for (const u of source) {
    const email = u.email.trim().toLowerCase();
    const role = ROLE_MAP[u.role];
    const label = `${u.full_name} <${email}> [${u.role}${u.agent_code ? ` ${u.agent_code}` : ""}]`;

    // Someone already in this company keeps their LeadCallient login; record
    // the mapping so their CallingCRM records still land on them.
    const already = byEmail.get(email);
    if (already?.workspace_id === ws.id) {
      if (u.id) idMap[u.id] = already.id;
      skipped.push(`${label}: already in this company`);
      continue;
    }
    if (only.length && !only.includes(email)) { skipped.push(`${label}: not in --only`); continue; }
    if (!role) { skipped.push(`${label}: role has no LeadCallient equivalent`); continue; }
    if (!include.includes(u.role)) { skipped.push(`${label}: role not included`); continue; }
    if (!all && !u.is_active) { skipped.push(`${label}: inactive in CallingCRM (use --all)`); continue; }
    if (!all && TEST_EMAIL.test(email)) { skipped.push(`${label}: test login (use --all)`); continue; }

    if (already) { skipped.push(`${label}: email already belongs to another LeadCallient company`); continue; }

    let agentCode = u.agent_code;
    if (agentCode && codesHere.has(agentCode)) {
      console.log(`  ! ${label}: agent code ${agentCode} is taken here, importing without a code`);
      agentCode = null;
    }

    const keepPassword = isBcrypt(u.password_hash);
    const temp = keepPassword ? null : tempPassword();
    console.log(`  + ${label} -> ${role}${keepPassword ? ", same password" : ", temporary password"}`);
    if (role === "agent" && u.is_active) activeAgents++;

    if (!apply) { created.push(label); continue; }

    let teamId: string | null = null;
    if (u.team) {
      teamId = teamIds.get(u.team.toLowerCase()) ?? null;
      if (!teamId) {
        const { data: t, error } = await db.from("teams").insert({ workspace_id: ws.id, name: u.team }).select("id").single();
        if (error) throw new Error(`Could not create team ${u.team}: ${error.message}`);
        teamId = t.id;
        teamIds.set(u.team.toLowerCase(), t.id);
      }
    }

    const { data: authUser, error: authErr } = await db.auth.admin.createUser({
      email,
      email_confirm: true,
      user_metadata: { full_name: u.full_name, imported_from: "callingcrm" },
      ...(keepPassword ? { password_hash: u.password_hash! } : { password: temp! }),
    });
    if (authErr || !authUser.user) {
      skipped.push(`${label}: login not created (${authErr?.message ?? "unknown error"})`);
      continue;
    }

    const { error: profErr } = await db.from("profiles").insert({
      id: authUser.user.id,
      workspace_id: ws.id,
      email,
      full_name: u.full_name,
      agent_code: agentCode,
      role,
      team_id: teamId,
      phone: u.phone,
      timezone: validTimezone(u.timezone),
      is_active: u.is_active,
      joined_on: u.joined_on,
      // The column defaults to true, which would force a reset even with the
      // copied hash: carry the CallingCRM value instead.
      must_change_password: keepPassword ? u.must_change_password === true : true,
      password_set_at: keepPassword ? new Date().toISOString() : null,
    });
    if (profErr) {
      await db.auth.admin.deleteUser(authUser.user.id).catch(() => {});
      skipped.push(`${label}: profile not created (${profErr.message})`);
      continue;
    }
    if (agentCode) codesHere.add(agentCode);
    if (u.id) idMap[u.id] = authUser.user.id;
    created.push(label);
    if (temp) temps.push(`${email}  ${temp}`);
  }

  console.log(`\n${apply ? "Created" : "Would create"}: ${created.length}`);
  console.log(`Skipped: ${skipped.length}`);
  for (const s of skipped) console.log(`  - ${s}`);
  if (activeAgents > ws.seat_limit) {
    console.log(`\n! ${activeAgents} active agents vs ${ws.seat_limit} agent seats. Raise the company's seats in the owner console, or the extra agents cannot be added/activated from the People page.`);
  }
  if (apply) {
    let previous: Record<string, string> = {};
    try {
      previous = JSON.parse(readFileSync(mapFile, "utf8"));
    } catch {
      /* first run */
    }
    writeFileSync(mapFile, JSON.stringify({ ...previous, ...idMap }, null, 2) + "\n");
    console.log(`\nUser id map: ${Object.keys({ ...previous, ...idMap }).length} people -> ${mapFile}`);
  }
  if (temps.length) {
    console.log("\nTemporary passwords (send each person their own; they must change it at first sign-in):");
    for (const t of temps) console.log(`  ${t}`);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
