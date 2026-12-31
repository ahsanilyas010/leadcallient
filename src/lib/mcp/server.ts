import "server-only";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { logMcpCall } from "./auth";
import {
  agentPerformance,
  bestCallTimes,
  callbacksDue,
  campaignReport,
  getLead,
  leadSourceQuality,
  listCampaigns,
  McpUserError,
  searchLeads,
  staleLeads,
  type McpContext,
} from "./data";

// The LeadCallient MCP server, built fresh for each request (stateless).
// Read-only in this release: every tool only reads the key's own company.

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

const id = z.string().uuid();
const days = (def: number, max: number) =>
  z.number().int().min(1).max(max).optional().describe(`How many days back to look (default ${def}, max ${max}).`);
const limit = z.number().int().min(1).max(25).optional().describe("How many rows to return (max 25).");
const campaignId = id.optional().describe("Limit to one campaign. Get ids from list_campaigns.");
const timezone = z
  .string()
  .max(64)
  .optional()
  .describe("IANA time zone for hours and days, e.g. Europe/London. Defaults to the campaign's time zone, else UTC.");

const INSTRUCTIONS = `LeadCallient is a calling CRM for outbound sales teams. These tools read one company's data, read-only.
Start with list_campaigns. Use campaign_report and agent_performance for results, best_call_times for when to call,
lead_source_quality to judge data sources, stale_leads and callbacks_due for what needs doing next, and
search_leads / get_lead for individual leads. Phone numbers are masked; lists return at most 25 rows.
Tell the user the period and scope each answer covers.`;

export function buildMcpServer(ctx: McpContext): McpServer {
  const server = new McpServer({ name: "leadcallient", version: "1.0.0" }, { instructions: INSTRUCTIONS });

  function tool<S extends z.ZodRawShape>(
    name: string,
    title: string,
    description: string,
    shape: S,
    run: (args: z.infer<z.ZodObject<S>>) => Promise<unknown>,
  ) {
    server.registerTool(name, { title, description, inputSchema: shape, annotations: { title, ...READ_ONLY } }, (async (
      args: z.infer<z.ZodObject<S>>,
    ) => {
      try {
        const result = await run(args);
        void logMcpCall(ctx, name, args as Record<string, unknown>, true);
        return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
      } catch (e) {
        void logMcpCall(ctx, name, args as Record<string, unknown>, false);
        const message = e instanceof McpUserError ? e.message : "Something went wrong reading LeadCallient. Try again.";
        return { isError: true, content: [{ type: "text" as const, text: message }] };
      }
    }) as never);
  }

  tool("list_campaigns", "List campaigns", "All campaigns in this company with status, country, time zone and calling window.", {}, () =>
    listCampaigns(ctx),
  );

  tool(
    "search_leads",
    "Search leads",
    "Find leads by name, company or email, and/or filter by campaign, status or agent. Returns up to 25 leads with masked phone numbers.",
    {
      query: z.string().max(80).optional().describe("Text to match in name, company or email."),
      campaign_id: campaignId,
      status: z.enum(["new", "assigned", "contacted", "qualified", "converted", "rejected"]).optional(),
      agent_id: id.optional().describe("Only leads assigned to this agent (user id)."),
      limit,
    },
    (a) => searchLeads(ctx, a),
  );

  tool(
    "get_lead",
    "Get a lead",
    "One lead with its notes, last 20 calls (outcome, agent, talk time) and callbacks.",
    { lead_id: id.describe("The lead's id, from search_leads.") },
    (a) => getLead(ctx, a),
  );

  tool(
    "callbacks_due",
    "Callbacks due",
    "Pending callbacks due in the next hours (default 24), including overdue ones, earliest first. Set only_overdue to see missed callbacks only.",
    {
      hours_ahead: z.number().int().min(1).max(168).optional(),
      only_overdue: z.boolean().optional(),
      agent_id: id.optional(),
      limit,
    },
    (a) => callbacksDue(ctx, a),
  );

  tool(
    "stale_leads",
    "Stale leads",
    "Open leads (new, assigned or contacted) that nobody has dialed for a number of days (default 14), oldest first.",
    { days: days(14, 365), campaign_id: campaignId, limit },
    (a) => staleLeads(ctx, a),
  );

  tool(
    "campaign_report",
    "Campaign report",
    "Dials, connects, conversions, DNC, talk time, connect and conversion rates, top outcomes and the current lead pipeline, for one campaign or all of them.",
    { campaign_id: campaignId, days: days(7, 365) },
    (a) => campaignReport(ctx, a),
  );

  tool(
    "agent_performance",
    "Agent performance",
    "Per agent: dials, connects, conversions, connect rate, talk time, dials per active day. Useful for coaching and staffing.",
    { campaign_id: campaignId, days: days(7, 90), timezone },
    (a) => agentPerformance(ctx, a),
  );

  tool(
    "best_call_times",
    "Best call times",
    "Connect rate by hour of day and day of week, and the three best hours to call.",
    { campaign_id: campaignId, days: days(30, 180), timezone },
    (a) => bestCallTimes(ctx, a),
  );

  tool(
    "lead_source_quality",
    "Lead source quality",
    "For leads added in the period, per data source: how many were dialed, qualified, converted and rejected.",
    { campaign_id: campaignId, days: days(90, 365) },
    (a) => leadSourceQuality(ctx, a),
  );

  return server;
}
