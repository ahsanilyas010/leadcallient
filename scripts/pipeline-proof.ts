// `npm run test:pipeline`
//
// Proves the pipeline against the live database: every lead sits in exactly
// one stage, "appointment overdue" and "re-engage" are calculated (never
// typed), the filters and ready-made views return exactly the leads a manual
// check says they should, each role sees only its own leads, moving a lead
// updates stage + status + history + audit together (and refuses Won/Lost
// without an outcome), and an admin-added outcome moves leads with no code
// change.
//
// Runs in the throwaway "ZZ Signup Test Co" workspace; everything it creates
// is removed by id.

import { config } from "dotenv";
config({ path: ".env.local" });
config();
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { RealDatabase } from "@/lib/supabase/real-types";
import { DEMO_PASSWORD } from "@/lib/seed/personas";
import { STARTER_VIEWS, toRpcFilters } from "@/lib/pipeline/filters";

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
const same = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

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

  const tag = `pl-${Date.now()}`;
  const stamp = String(Date.now()).slice(-6);
  const phone = (n: number) => `+447700${`9${stamp.slice(0, 3)}${String(n).padStart(2, "0")}`}`;
  const created = { users: [] as string[], campaigns: [] as string[], leads: [] as string[], clients: [] as string[], disps: [] as string[] };
  const day = 86_400_000;
  const ago = (d: number) => new Date(Date.now() - d * day).toISOString();

  try {
    const mkUser = async (role: "agent" | "ops_manager" | "qa_analyst") => {
      const email = `${tag}-${role}-${created.users.length}@leadcallient.demo`;
      const { data: u, error } = await svc.auth.admin.createUser({ email, password: DEMO_PASSWORD, email_confirm: true });
      if (error || !u.user) throw new Error(`temp ${role}: ${error?.message}`);
      created.users.push(u.user.id);
      const { error: pe } = await svc.from("profiles").insert({ id: u.user.id, workspace_id: wsId, email, full_name: `Proof ${role}`, role, must_change_password: false });
      if (pe) throw new Error(`temp ${role} profile: ${pe.message}`);
      return signIn(email, DEMO_PASSWORD);
    };
    const agA = await mkUser("agent");
    const agB = await mkUser("agent");
    const mgr = await mkUser("ops_manager");
    const qa = await mkUser("qa_analyst");

    const { data: client } = await svc.from("clients").insert({ workspace_id: wsId, name: `${tag} client` }).select("id").single();
    created.clients.push(client!.id);
    const { data: camp } = await svc
      .from("campaigns")
      .insert({ workspace_id: wsId, client_id: client!.id, name: `${tag} camp`, country: "GB", timezone: "Europe/London", status: "active", max_attempts: 3, cooling_off_hours: 1 })
      .select("id")
      .single();
    created.campaigns.push(camp!.id);
    for (const a of [agA, agB]) await svc.from("campaign_assignments").insert({ workspace_id: wsId, campaign_id: camp!.id, user_id: a.id });

    const mkLead = async (n: number, over: Record<string, unknown> = {}) => {
      const { data, error } = await svc
        .from("leads")
        .insert({ workspace_id: wsId, campaign_id: camp!.id, phone_e164: phone(n), full_name: `${tag} lead ${n}`, company_name: `${tag} Co ${n}`, source: "proof", screening_status: "passed", screened_at: new Date().toISOString(), email: `l${n}@example.test`, ...over })
        .select("id")
        .single();
      if (error || !data) throw new Error(`lead ${n}: ${error?.message}`);
      created.leads.push(data.id);
      return data.id;
    };
    const L = {
      fresh: await mkLead(1, { assigned_to: agA.id }),
      overdueAppt: await mkLead(2, { assigned_to: agA.id, stage: "appointment_set", appointment_at: ago(2) }),
      upcomingAppt: await mkLead(3, { assigned_to: agA.id, stage: "appointment_set", appointment_at: new Date(Date.now() + 2 * day).toISOString() }),
      quiet: await mkLead(4, { assigned_to: agA.id, stage: "contacted", last_contact_at: ago(10), attempts: 2 }),
      recent: await mkLead(5, { assigned_to: agA.id, stage: "contacted", last_contact_at: ago(1) }),
      won: await mkLead(6, { assigned_to: agA.id, stage: "won" }),
      lost: await mkLead(7, { assigned_to: agA.id, stage: "lost" }),
      bs: await mkLead(8, { assigned_to: agB.id, email: null }),
      free: await mkLead(9),
    };
    const ids = created.leads;
    await svc.from("callbacks").insert({ workspace_id: wsId, lead_id: L.fresh, agent_id: agA.id, due_at: ago(0.01), status: "pending" });
    await svc.from("leads").update({ stage: "callback" }).eq("id", L.fresh);

    const run = async (c: SupabaseClient<RealDatabase>, filters: Record<string, unknown> = {}) => {
      const r = await c.rpc("pipeline_leads", { p_filters: filters as never, p_limit: 1000, p_offset: 0 });
      if (r.error) throw new Error(`pipeline_leads: ${r.error.message}`);
      return (r.data ?? []).filter((x) => ids.includes(x.id));
    };

    console.log("\n1. Every lead is in exactly one stage; two stages are calculated");
    const all = await run(mgr.c);
    check(all.length === ids.length && new Set(all.map((x) => x.id)).size === ids.length, "each lead appears exactly once", `${all.length}/${ids.length}`);
    const ds = (id: string) => all.find((x) => x.id === id)?.display_stage;
    check(ds(L.overdueAppt) === "appointment_overdue", "a booked time in the past is Appointment overdue (stored stage is still appointment_set)");
    check(ds(L.upcomingAppt) === "appointment_set", "a booked time in the future stays Appointment set");
    check(ds(L.quiet) === "reengage", "7+ days quiet is Re-engage, calculated");
    check(ds(L.recent) === "contacted", "contacted yesterday is not Re-engage");
    check(ds(L.fresh) === "callback" && ds(L.won) === "won" && ds(L.lost) === "lost", "callback, won and lost are shown as stored");
    const { data: stored } = await svc.from("leads").select("stage").eq("id", L.overdueAppt).single();
    check(stored?.stage === "appointment_set", "nothing was written to make it overdue");

    console.log("\n2. Filters match a manual check");
    const f1 = await run(mgr.c, { stage: ["reengage"] });
    check(same(f1.map((x) => x.id), [L.quiet]), "stage = Re-engage", f1.map((x) => x.id));
    const f2 = await run(mgr.c, { quiet_days: 7 });
    check(f2.some((x) => x.id === L.quiet) && !f2.some((x) => x.id === L.recent), "quiet for 7+ days");
    const f3 = await run(mgr.c, { next_action: "overdue" });
    check(same(f3.map((x) => x.id), [L.fresh, L.overdueAppt]), "next action overdue = the due callback and the missed appointment", f3.map((x) => x.id));
    const f4 = await run(mgr.c, { agent: ["unassigned"] });
    check(same(f4.map((x) => x.id), [L.free]), "agent = unassigned");
    const f5 = await run(mgr.c, { has_email: false });
    check(same(f5.map((x) => x.id), [L.bs]), "has email = no");
    const f6 = await run(mgr.c, { attempts_min: 2 });
    check(same(f6.map((x) => x.id), [L.quiet]), "attempts at least 2");
    const f7 = await run(mgr.c, { q: `${tag} co 3` });
    check(same(f7.map((x) => x.id), [L.upcomingAppt]), "free-text search on company");
    const f8 = await run(mgr.c, { stage: ["won", "lost"], campaign: [camp!.id] });
    check(same(f8.map((x) => x.id), [L.won, L.lost]), "OR inside a list, AND across filters");

    console.log("\n3. Ready-made views = the equivalent manual filters");
    const manual: Record<string, (typeof all)[number]["id"][]> = {
      "overdue-appointments": all.filter((x) => x.stage === "appointment_set" && x.appointment_at && new Date(x.appointment_at) < new Date()).map((x) => x.id),
      reengage: all.filter((x) => x.display_stage === "reengage").map((x) => x.id),
      "callbacks-today": all.filter((x) => x.stage === "callback" && x.next_action_at && x.next_action_at.slice(0, 10) === new Date().toISOString().slice(0, 10)).map((x) => x.id),
    };
    for (const v of STARTER_VIEWS.filter((s) => s.id in manual)) {
      const got = await run(mgr.c, toRpcFilters(v.filters));
      check(same(got.map((x) => x.id), manual[v.id]), `view "${v.name}" returns the same leads as the manual check`, { got: got.map((x) => x.id), want: manual[v.id] });
    }

    console.log("\n4. Each role sees only its own");
    const a = await run(agA.c);
    check(a.some((x) => x.id === L.fresh) && a.some((x) => x.id === L.free), "agent sees own and unassigned leads");
    check(!a.some((x) => x.id === L.bs), "agent never sees another agent's lead");
    const q = await qa.c.rpc("pipeline_leads", { p_filters: {} as never, p_limit: 10, p_offset: 0 });
    check(!!q.error, "QA is refused", q.error?.message);

    console.log("\n5. Moving a lead");
    const noOutcome = await agA.c.rpc("move_lead_stage", { p_lead_id: L.recent, p_stage: "won" });
    check(!!noOutcome.error && /outcome/i.test(noOutcome.error.message), "Won without an outcome is refused", noOutcome.error?.message);
    const noDate = await agA.c.rpc("move_lead_stage", { p_lead_id: L.recent, p_stage: "callback" });
    check(!!noDate.error, "Callback without a date is refused", noDate.error?.message);
    const computed = await agA.c.rpc("move_lead_stage", { p_lead_id: L.recent, p_stage: "reengage" });
    check(!!computed.error, "a calculated stage can't be set by hand", computed.error?.message);
    const notMine = await agA.c.rpc("move_lead_stage", { p_lead_id: L.bs, p_stage: "contacted" });
    check(!!notMine.error, "cannot move another agent's lead", notMine.error?.message);
    const won = await agA.c.rpc("move_lead_stage", { p_lead_id: L.recent, p_stage: "won", p_disposition_code: "converted_paying_client", p_note: "signed" });
    check(!won.error, "Won with an outcome succeeds", won.error?.message);
    const { data: wl } = await svc.from("leads").select("stage, status").eq("id", L.recent).single();
    check(wl?.stage === "won" && wl?.status === "converted", "stage and status moved together", wl);
    const { data: ev } = await svc.from("lead_stage_events").select("from_stage, to_stage, actor_id").eq("lead_id", L.recent);
    check((ev ?? []).length === 1 && ev![0].from_stage === "contacted" && ev![0].to_stage === "won" && ev![0].actor_id === agA.id, "history says who, from and to", ev);
    const { data: audit } = await svc.from("audit_log").select("id").eq("entity_type", "lead").eq("entity_id", L.recent);
    check((audit ?? []).length >= 1, "the change is in the audit trail");
    const cbDue = new Date(Date.now() + day).toISOString();
    const cb = await agA.c.rpc("move_lead_stage", { p_lead_id: L.upcomingAppt, p_stage: "callback", p_due_at: cbDue });
    const { data: cbs } = await svc.from("callbacks").select("id").eq("lead_id", L.upcomingAppt).eq("status", "pending");
    check(!cb.error && (cbs ?? []).length === 1, "moving to Callback books the callback", cb.error?.message);
    // status <-> stage stay in step for the older screens
    await svc.from("leads").update({ status: "rejected" }).eq("id", L.free);
    const { data: sync } = await svc.from("leads").select("stage").eq("id", L.free).single();
    check(sync?.stage === "lost", "setting status = rejected moves the stage to Lost");

    console.log("\n6. An admin adds an outcome: no code change");
    const mk = await mgr.c
      .from("dispositions")
      .insert({ workspace_id: wsId, code: `x_${tag.replace(/-/g, "_")}`, label: `${tag} site visit`, outcome_group: "connect", target_stage: "close", counts_as_attempt: false, requires_datetime: false, sort: 999 })
      .select("id, code")
      .single();
    check(!mk.error && !!mk.data, "a manager can add an outcome to their workspace", mk.error?.message);
    if (mk.data) created.disps.push(mk.data.id);
    const agentAdd = await agA.c.from("dispositions").insert({ workspace_id: wsId, code: "x_agent_try", label: "nope", outcome_group: "connect", sort: 1 });
    check(!!agentAdd.error, "an agent cannot", agentAdd.error?.message);
    const shadow = await mgr.c.from("dispositions").insert({ workspace_id: wsId, code: "no_answer", label: "shadow", outcome_group: "connect", sort: 1 });
    check(!!shadow.error, "a workspace outcome can't reuse a built-in code", shadow.error?.message);
    if (mk.data) {
      await svc.from("leads").update({ claimed_by: agA.id, claimed_at: new Date().toISOString() }).eq("id", L.fresh);
      const before = (await svc.from("leads").select("attempts").eq("id", L.fresh).single()).data?.attempts ?? 0;
      const rec = await agA.c.rpc("record_call_attempt", { p_lead_id: L.fresh, p_disposition_code: mk.data.code, p_notes: "visited" });
      check(!rec.error, "agent logs the new outcome", rec.error?.message);
      const { data: after } = await svc.from("leads").select("stage, attempts").eq("id", L.fresh).single();
      check(after?.stage === "close", "it moved the lead to its stage", after);
      check(after?.attempts === before, "and, set not to count, left attempts alone", after);
    }
    const needDate = await svc.from("leads").update({ claimed_by: agA.id, claimed_at: new Date().toISOString() }).eq("id", L.upcomingAppt);
    void needDate;
    const apptNoDate = await agA.c.rpc("record_call_attempt", { p_lead_id: L.upcomingAppt, p_disposition_code: "appointment_set" });
    check(!!apptNoDate.error && /date and time/i.test(apptNoDate.error.message), "an outcome that needs a date refuses without one", apptNoDate.error?.message);
  } finally {
    console.log("\n[cleanup]");
    try {
      if (created.leads.length) {
        await svc.from("calls").delete().in("lead_id", created.leads);
        await svc.from("callbacks").delete().in("lead_id", created.leads);
        await svc.from("lead_stage_events").delete().in("lead_id", created.leads);
        await svc.from("leads").delete().in("id", created.leads);
      }
      if (created.disps.length) await svc.from("dispositions").delete().in("id", created.disps);
      if (created.campaigns.length) {
        await svc.from("campaign_assignments").delete().in("campaign_id", created.campaigns);
        await svc.from("campaigns").delete().in("id", created.campaigns);
      }
      if (created.clients.length) await svc.from("clients").delete().in("id", created.clients);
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
  console.log("\nAll pipeline checks passed.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
