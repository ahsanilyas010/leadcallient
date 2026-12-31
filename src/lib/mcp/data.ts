import "server-only";
import { createServiceClient } from "@/lib/supabase/service";
import {
  agentLines,
  bestHours,
  groupBy,
  hourLines,
  maskPhone,
  safeTimeZone,
  searchTerm,
  sourceLines,
  topOutcomes,
  totals,
  type CallFact,
  type LeadFact,
} from "./analytics";

// Read-only data access for the MCP server. The service role bypasses
// row-level security, so EVERY query here is scoped by the key's workspace_id,
// and every lead query also skips trashed rows (deleted_at is null). Results
// that carry personal data are capped at MAX_ROWS per call, and phone numbers
// are masked.

export interface McpContext {
  workspaceId: string;
  apiKeyId: string;
}

export const MAX_ROWS = 25;
const MAX_CALLS = 20_000; // calls read for one report
const MAX_LEADS = 20_000; // leads read for the lead-source report
const PAGE = 1000;

const db = () => createServiceClient();

export function clampLimit(n: number | undefined, def = MAX_ROWS): number {
  if (!n || !Number.isFinite(n)) return def;
  return Math.max(1, Math.min(MAX_ROWS, Math.floor(n)));
}

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

async function agentNames(workspaceId: string): Promise<Map<string, string>> {
  const { data } = await db().from("profiles").select("id, full_name").eq("workspace_id", workspaceId);
  return new Map((data ?? []).map((p) => [p.id, p.full_name]));
}

async function campaignNames(workspaceId: string): Promise<Map<string, { name: string; timezone: string }>> {
  const { data } = await db().from("campaigns").select("id, name, timezone").eq("workspace_id", workspaceId);
  return new Map((data ?? []).map((c) => [c.id, { name: c.name, timezone: c.timezone }]));
}

// A campaign id from the caller is only used once it is confirmed to belong
// to this workspace.
async function ownCampaign(ctx: McpContext, campaignId: string | undefined) {
  if (!campaignId) return null;
  const { data } = await db()
    .from("campaigns")
    .select("id, name, timezone")
    .eq("workspace_id", ctx.workspaceId)
    .eq("id", campaignId)
    .maybeSingle();
  if (!data) throw new McpUserError("No campaign with that id in this company. Use list_campaigns to see the ids.");
  return data;
}

export class McpUserError extends Error {}

// ---------------------------------------------------------------- Find

export async function listCampaigns(ctx: McpContext) {
  const { data, error } = await db()
    .from("campaigns")
    .select("id, name, status, country, timezone, max_attempts, require_screening, calling_window_start, calling_window_end, created_at")
    .eq("workspace_id", ctx.workspaceId)
    .order("name")
    .limit(200);
  if (error) throw new Error(error.message);
  return { campaigns: data ?? [] };
}

const LEAD_SUMMARY_COLS =
  "id, full_name, company_name, job_title, email, phone_e164, status, screening_status, campaign_id, assigned_to, attempts, last_attempt_at, last_contact_at, appointment_at, next_step, tags, city, country_code, created_at";

type LeadSummaryRow = {
  id: string;
  full_name: string | null;
  company_name: string | null;
  job_title: string | null;
  email: string | null;
  phone_e164: string | null;
  status: string;
  screening_status: string;
  campaign_id: string | null;
  assigned_to: string | null;
  attempts: number;
  last_attempt_at: string | null;
  last_contact_at: string | null;
  appointment_at: string | null;
  next_step: string | null;
  tags: string[];
  city: string | null;
  country_code: string | null;
  created_at: string;
};

function leadSummary(r: LeadSummaryRow, agents: Map<string, string>, campaigns: Map<string, { name: string }>) {
  const { phone_e164, assigned_to, campaign_id, ...rest } = r;
  return {
    ...rest,
    phone: maskPhone(phone_e164),
    campaign_id,
    campaign: campaign_id ? (campaigns.get(campaign_id)?.name ?? null) : null,
    assigned_to,
    agent: assigned_to ? (agents.get(assigned_to) ?? null) : null,
  };
}

export async function searchLeads(
  ctx: McpContext,
  args: { query?: string; campaign_id?: string; status?: string; agent_id?: string; limit?: number },
) {
  const limit = clampLimit(args.limit);
  await ownCampaign(ctx, args.campaign_id);
  let q = db()
    .from("leads")
    .select(LEAD_SUMMARY_COLS, { count: "exact" })
    .eq("workspace_id", ctx.workspaceId)
    .is("deleted_at", null);
  if (args.campaign_id) q = q.eq("campaign_id", args.campaign_id);
  if (args.status) q = q.eq("status", args.status);
  if (args.agent_id) q = q.eq("assigned_to", args.agent_id);
  const term = searchTerm(args.query);
  if (term) q = q.or(`full_name.ilike.%${term}%,company_name.ilike.%${term}%,email.ilike.%${term}%`);
  const { data, error, count } = await q.order("updated_at", { ascending: false }).limit(limit);
  if (error) throw new Error(error.message);
  const [agents, campaigns] = await Promise.all([agentNames(ctx.workspaceId), campaignNames(ctx.workspaceId)]);
  return {
    total_matches: count ?? null,
    returned: (data ?? []).length,
    note: (count ?? 0) > limit ? `Showing ${limit} of ${count}. Narrow the search to see others.` : undefined,
    leads: ((data ?? []) as LeadSummaryRow[]).map((r) => leadSummary(r, agents, campaigns)),
  };
}

export async function getLead(ctx: McpContext, args: { lead_id: string }) {
  const { data: lead, error } = await db()
    .from("leads")
    .select(`${LEAD_SUMMARY_COLS}, agent_notes, website, region, postcode, source, data_source_id`)
    .eq("workspace_id", ctx.workspaceId)
    .eq("id", args.lead_id)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!lead) throw new McpUserError("No lead with that id in this company.");

  const [{ data: calls }, { data: callbacks }, agents, campaigns] = await Promise.all([
    db()
      .from("calls")
      .select("id, started_at, answered_at, ended_at, agent_id, notes, dispositions(label, outcome_group)")
      .eq("workspace_id", ctx.workspaceId)
      .eq("lead_id", args.lead_id)
      .order("started_at", { ascending: false })
      .limit(20),
    db()
      .from("callbacks")
      .select("id, due_at, status, agent_id")
      .eq("workspace_id", ctx.workspaceId)
      .eq("lead_id", args.lead_id)
      .order("due_at", { ascending: false })
      .limit(10),
    agentNames(ctx.workspaceId),
    campaignNames(ctx.workspaceId),
  ]);

  const l = lead as LeadSummaryRow & { agent_notes: string | null };
  return {
    lead: {
      ...leadSummary(l, agents, campaigns),
      notes: l.agent_notes ? l.agent_notes.slice(0, 2000) : null,
    },
    recent_calls: (calls ?? []).map((c) => ({
      started_at: c.started_at,
      agent: agents.get(c.agent_id) ?? null,
      outcome: c.dispositions?.label ?? null,
      outcome_group: c.dispositions?.outcome_group ?? null,
      talk_seconds:
        c.answered_at && c.ended_at ? Math.max(0, Math.round((Date.parse(c.ended_at) - Date.parse(c.answered_at)) / 1000)) : 0,
      notes: c.notes ? c.notes.slice(0, 500) : null,
    })),
    callbacks: (callbacks ?? []).map((cb) => ({
      due_at: cb.due_at,
      status: cb.status,
      agent: cb.agent_id ? (agents.get(cb.agent_id) ?? null) : null,
    })),
  };
}

export async function callbacksDue(
  ctx: McpContext,
  args: { hours_ahead?: number; only_overdue?: boolean; agent_id?: string; limit?: number },
) {
  const limit = clampLimit(args.limit);
  const now = Date.now();
  const until = args.only_overdue
    ? new Date(now - 15 * 60_000).toISOString()
    : new Date(now + Math.max(1, Math.min(24 * 7, args.hours_ahead ?? 24)) * 3600_000).toISOString();
  let q = db()
    .from("callbacks")
    .select("id, due_at, agent_id, lead_id, snooze_count, leads!inner(full_name, company_name, status, deleted_at, campaign_id)", {
      count: "exact",
    })
    .eq("workspace_id", ctx.workspaceId)
    .eq("status", "pending")
    .is("leads.deleted_at", null)
    .lte("due_at", until);
  if (args.agent_id) q = q.eq("agent_id", args.agent_id);
  const { data, error, count } = await q.order("due_at", { ascending: true }).limit(limit);
  if (error) throw new Error(error.message);
  const [agents, campaigns] = await Promise.all([agentNames(ctx.workspaceId), campaignNames(ctx.workspaceId)]);
  const overdueCut = now - 15 * 60_000;
  return {
    total: count ?? null,
    returned: (data ?? []).length,
    callbacks: (data ?? []).map((cb) => ({
      due_at: cb.due_at,
      overdue: Date.parse(cb.due_at) < overdueCut,
      lead_id: cb.lead_id,
      lead: cb.leads?.full_name ?? null,
      company: cb.leads?.company_name ?? null,
      lead_status: cb.leads?.status ?? null,
      campaign: cb.leads?.campaign_id ? (campaigns.get(cb.leads.campaign_id)?.name ?? null) : null,
      agent: cb.agent_id ? (agents.get(cb.agent_id) ?? null) : null,
      unassigned: !cb.agent_id,
      snoozed_times: cb.snooze_count,
    })),
  };
}

export async function staleLeads(ctx: McpContext, args: { days?: number; campaign_id?: string; limit?: number }) {
  const limit = clampLimit(args.limit);
  const days = Math.max(1, Math.min(365, args.days ?? 14));
  await ownCampaign(ctx, args.campaign_id);
  const cutoff = daysAgo(days);
  let q = db()
    .from("leads")
    .select(LEAD_SUMMARY_COLS, { count: "exact" })
    .eq("workspace_id", ctx.workspaceId)
    .is("deleted_at", null)
    .in("status", ["new", "assigned", "contacted"])
    .or(`last_attempt_at.lt.${cutoff},and(last_attempt_at.is.null,created_at.lt.${cutoff})`);
  if (args.campaign_id) q = q.eq("campaign_id", args.campaign_id);
  const { data, error, count } = await q.order("last_attempt_at", { ascending: true, nullsFirst: true }).limit(limit);
  if (error) throw new Error(error.message);
  const [agents, campaigns] = await Promise.all([agentNames(ctx.workspaceId), campaignNames(ctx.workspaceId)]);
  return {
    definition: `Open leads (new, assigned or contacted) not dialed in the last ${days} days.`,
    total: count ?? null,
    returned: (data ?? []).length,
    leads: ((data ?? []) as LeadSummaryRow[]).map((r) => leadSummary(r, agents, campaigns)),
  };
}

// ---------------------------------------------------------------- Decide

async function loadCalls(ctx: McpContext, days: number, campaignId?: string): Promise<{ calls: CallFact[]; truncated: boolean }> {
  const since = daysAgo(days);
  const out: CallFact[] = [];
  for (let from = 0; from < MAX_CALLS; from += PAGE) {
    let q = db()
      .from("calls")
      .select("campaign_id, agent_id, started_at, answered_at, ended_at, dispositions(label, outcome_group)")
      .eq("workspace_id", ctx.workspaceId)
      .gte("started_at", since);
    if (campaignId) q = q.eq("campaign_id", campaignId);
    const { data, error } = await q.order("started_at", { ascending: false }).range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    for (const c of data ?? []) {
      out.push({
        campaignId: c.campaign_id,
        agentId: c.agent_id,
        startedAt: c.started_at,
        answeredAt: c.answered_at,
        endedAt: c.ended_at,
        outcomeGroup: c.dispositions?.outcome_group ?? null,
        outcomeLabel: c.dispositions?.label ?? null,
      });
    }
    if ((data ?? []).length < PAGE) return { calls: out, truncated: false };
  }
  return { calls: out, truncated: true };
}

function clampDays(d: number | undefined, def: number, max = 365): number {
  if (!d || !Number.isFinite(d)) return def;
  return Math.max(1, Math.min(max, Math.floor(d)));
}

const LEAD_STATUSES = ["new", "assigned", "contacted", "qualified", "converted", "rejected"] as const;

async function pipelineCounts(ctx: McpContext, campaignId?: string) {
  const entries = await Promise.all(
    LEAD_STATUSES.map(async (s) => {
      let q = db()
        .from("leads")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", ctx.workspaceId)
        .is("deleted_at", null)
        .eq("status", s);
      if (campaignId) q = q.eq("campaign_id", campaignId);
      const { count } = await q;
      return [s, count ?? 0] as const;
    }),
  );
  return Object.fromEntries(entries);
}

export async function campaignReport(ctx: McpContext, args: { campaign_id?: string; days?: number }) {
  const days = clampDays(args.days, 7);
  const camp = await ownCampaign(ctx, args.campaign_id);
  const [{ calls, truncated }, pipeline, campaigns] = await Promise.all([
    loadCalls(ctx, days, camp?.id),
    pipelineCounts(ctx, camp?.id),
    campaignNames(ctx.workspaceId),
  ]);
  const perCampaign = camp
    ? undefined
    : [...groupBy(calls, (c) => c.campaignId ?? "none").entries()]
        .map(([id, list]) => ({ campaign: id === "none" ? "(no campaign)" : (campaigns.get(id)?.name ?? id), campaign_id: id, ...totals(list) }))
        .sort((a, b) => b.dials - a.dials);
  return {
    scope: camp ? `Campaign "${camp.name}"` : "All campaigns",
    period_days: days,
    calls: totals(calls),
    top_outcomes: topOutcomes(calls),
    lead_pipeline_now: pipeline,
    by_campaign: perCampaign,
    truncated: truncated ? `Only the latest ${MAX_CALLS} calls were counted.` : undefined,
    definitions: "connect = outcome group connect or conversion; connectRate = connects / dials; conversionRate = conversions / connects.",
  };
}

export async function agentPerformance(ctx: McpContext, args: { campaign_id?: string; days?: number; timezone?: string }) {
  const days = clampDays(args.days, 7, 90);
  const camp = await ownCampaign(ctx, args.campaign_id);
  const tz = safeTimeZone(args.timezone ?? camp?.timezone);
  const [{ calls, truncated }, agents] = await Promise.all([loadCalls(ctx, days, camp?.id), agentNames(ctx.workspaceId)]);
  const lines = agentLines(calls, tz).map((l) => ({ agent: agents.get(l.agentId) ?? "(removed user)", ...l }));
  const team = totals(calls);
  return {
    scope: camp ? `Campaign "${camp.name}"` : "All campaigns",
    period_days: days,
    time_zone: tz,
    team,
    agents: lines,
    truncated: truncated ? `Only the latest ${MAX_CALLS} calls were counted.` : undefined,
  };
}

export async function bestCallTimes(ctx: McpContext, args: { campaign_id?: string; days?: number; timezone?: string }) {
  const days = clampDays(args.days, 30, 180);
  const camp = await ownCampaign(ctx, args.campaign_id);
  const tz = safeTimeZone(args.timezone ?? camp?.timezone);
  const { calls, truncated } = await loadCalls(ctx, days, camp?.id);
  const { hours, weekdays } = hourLines(calls, tz);
  return {
    scope: camp ? `Campaign "${camp.name}"` : "All campaigns",
    period_days: days,
    time_zone: tz,
    best_hours: bestHours(hours),
    hours: hours.filter((h) => h.dials > 0),
    weekdays,
    note: "best_hours only includes hours with at least 20 dials.",
    truncated: truncated ? `Only the latest ${MAX_CALLS} calls were counted.` : undefined,
  };
}

export async function leadSourceQuality(ctx: McpContext, args: { days?: number; campaign_id?: string }) {
  const days = clampDays(args.days, 90);
  const camp = await ownCampaign(ctx, args.campaign_id);
  const since = daysAgo(days);
  const facts: LeadFact[] = [];
  let truncated = true;
  for (let from = 0; from < MAX_LEADS; from += PAGE) {
    let q = db()
      .from("leads")
      .select("data_source_id, source, status, attempts")
      .eq("workspace_id", ctx.workspaceId)
      .is("deleted_at", null)
      .gte("created_at", since);
    if (camp) q = q.eq("campaign_id", camp.id);
    const { data, error } = await q.order("created_at", { ascending: false }).range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    for (const l of data ?? []) {
      facts.push({
        sourceKey: l.data_source_id ?? (l.source ? `upload:${l.source}` : "unknown"),
        status: l.status,
        attempts: l.attempts,
      });
    }
    if ((data ?? []).length < PAGE) {
      truncated = false;
      break;
    }
  }
  const { data: sources } = await db().from("data_sources").select("id, name, lawful_basis").eq("workspace_id", ctx.workspaceId);
  const names = new Map((sources ?? []).map((s) => [s.id, s.name]));
  return {
    scope: camp ? `Campaign "${camp.name}"` : "All campaigns",
    period_days: days,
    sources: sourceLines(facts).map((s) => ({
      source: names.get(s.sourceKey) ?? (s.sourceKey.startsWith("upload:") ? s.sourceKey.slice(7) : "(no source recorded)"),
      ...s,
    })),
    definitions: "dialed = leads with at least one attempt; qualifiedRate = (qualified + converted) / dialed; rejectedRate = rejected / dialed.",
    truncated: truncated ? `Only the latest ${MAX_LEADS} leads were counted.` : undefined,
  };
}
