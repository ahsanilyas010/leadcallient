import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { checkRealRateLimit } from "@/lib/rate-limit";
import { hashIntakeToken, INTAKE_TOKEN_PREFIX } from "@/lib/leads/intake-token";
import { logIntakeEvent, processInbound } from "@/lib/leads/intake-process";
import { normalizeInbound, truthy } from "@/lib/leads/intake-normalize";
import { getWorkspaceInboundDefaults } from "@/lib/integrations/store";

// Inbound lead webhook: Clay HTTP API, Browser Lead Clipper extension, Zapier,
// landing pages, or any external tool POSTs a single lead JSON object — or a
// batch `{ leads: [...] }` (up to 50) — and real `leads` (or optional
// `unphoned_contacts`) rows are created for the token's workspace.
//
// Per-delivery `consent: true` + `consent_text` are ALWAYS required.

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_BATCH = 50;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Lead-Token, X-Lead-Source, X-Dry-Run",
  "Access-Control-Max-Age": "86400",
};

function jsonCors(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: CORS_HEADERS });
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

function clientIp(req: NextRequest): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

export async function POST(req: NextRequest) {
  const ip = clientIp(req);
  if (!(await checkRealRateLimit("leads_inbound_ip", ip, 120, 3600))) {
    return jsonCors({ error: "Too many requests. Try again later." }, 429);
  }

  const auth = req.headers.get("authorization") ?? "";
  const token = auth.toLowerCase().startsWith("bearer ")
    ? auth.slice(7).trim()
    : (req.headers.get("x-lead-token") ?? "").trim();
  if (!token) return jsonCors({ error: "Missing token." }, 401);

  const admin = createServiceClient();
  const { data: tokenRow } = await admin
    .from("lead_intake_tokens")
    .select("id, workspace_id")
    .eq("token_hash", hashIntakeToken(token))
    .maybeSingle();
  if (!tokenRow) {
    if (token.startsWith(INTAKE_TOKEN_PREFIX) && token.length >= 10) {
      const { data: owner } = await admin
        .from("lead_intake_tokens")
        .select("id, workspace_id")
        .eq("token_prefix", token.slice(0, 10))
        .maybeSingle();
      if (owner) {
        await logIntakeEvent(admin, {
          workspaceId: owner.workspace_id,
          tokenId: owner.id,
          source: null,
          status: 401,
          outcome: "unauthorized",
          error: "token did not match",
        });
      }
    }
    return jsonCors({ error: "Invalid token." }, 401);
  }
  const workspaceId = tokenRow.workspace_id;

  if (!(await checkRealRateLimit("leads_inbound_ws", workspaceId, 600, 3600))) {
    return jsonCors({ error: "Too many requests. Try again later." }, 429);
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    await logIntakeEvent(admin, {
      workspaceId,
      tokenId: tokenRow.id,
      source: null,
      status: 400,
      outcome: "invalid",
      error: "body is not valid JSON",
    });
    return jsonCors({ error: "Invalid JSON body." }, 400);
  }

  const dryRun = truthy(req.nextUrl.searchParams.get("dry_run")) || truthy(req.headers.get("x-dry-run"));
  const sourceHeader = req.headers.get("x-lead-source");

  // Batch payload support: `{ leads: [...] }` (or a top-level JSON array)
  const batchItems: unknown[] | null = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { leads?: unknown }).leads)
      ? ((raw as { leads: unknown[] }).leads)
      : null;

  if (batchItems) {
    if (batchItems.length === 0) return jsonCors({ error: "Batch array is empty." }, 400);
    if (batchItems.length > MAX_BATCH) {
      return jsonCors({ error: `Send at most ${MAX_BATCH} leads per batch request.` }, 400);
    }
    // Separate batch budget (12 batches × 50 leads = 600 leads/hr alongside
    // the 600 single-lead requests/hr bucket).
    if (!(await checkRealRateLimit("leads_inbound_batch_ws", workspaceId, 12, 3600))) {
      return jsonCors({ error: "Batch rate limit reached. Try again later." }, 429);
    }

    const batchDefaults =
      raw && typeof raw === "object" && !Array.isArray(raw)
        ? (raw as {
            campaign_id?: unknown;
            source?: unknown;
            consent?: unknown;
            consent_text?: unknown;
            allow_unphoned?: unknown;
          })
        : {};
    const topSource = typeof batchDefaults.source === "string" ? batchDefaults.source : sourceHeader;

    // Fetch workspace defaults & campaigns ONCE for the entire batch (no N+1 queries).
    const [wsDefaults, { data: campaigns }] = await Promise.all([
      getWorkspaceInboundDefaults(workspaceId, topSource),
      admin.from("campaigns").select("id, name, code, country, status").eq("workspace_id", workspaceId).limit(500),
    ]);
    const preloadedCampaigns = campaigns ?? [];

    const results: Record<string, unknown>[] = [];
    let created = 0;
    let duplicates = 0;
    let suppressed = 0;
    let invalid = 0;
    let errors = 0;

    for (const item of batchItems) {
      const merged =
        item && typeof item === "object" && !Array.isArray(item)
          ? {
              ...(typeof batchDefaults.campaign_id === "string" ? { campaign_id: batchDefaults.campaign_id } : {}),
              ...(typeof batchDefaults.source === "string" ? { source: batchDefaults.source } : {}),
              ...(batchDefaults.consent !== undefined ? { consent: batchDefaults.consent } : {}),
              ...(typeof batchDefaults.consent_text === "string" ? { consent_text: batchDefaults.consent_text } : {}),
              ...(batchDefaults.allow_unphoned !== undefined ? { allow_unphoned: batchDefaults.allow_unphoned } : {}),
              ...(item as Record<string, unknown>),
            }
          : item;
      const r = await processInbound({
        admin,
        workspaceId,
        raw: merged,
        ip,
        dryRun,
        sourceHeader: topSource,
        defaultCampaignId: wsDefaults.defaultCampaignId,
        allowUnphoned: wsDefaults.allowUnphoned,
        preloadedCampaigns,
      });
      if (r.outcome === "created") created++;
      else if (r.outcome === "duplicate") duplicates++;
      else if (r.outcome === "suppressed") suppressed++;
      else if (r.outcome === "error") errors++;
      else invalid++;
      results.push({ status: r.status, outcome: r.outcome, ...r.body });

      if (!dryRun && !(r.body as { dry_run?: boolean }).dry_run) {
        await logIntakeEvent(admin, {
          workspaceId,
          tokenId: tokenRow.id,
          source: r.source,
          status: r.status,
          outcome: r.outcome,
          leadId: r.leadId,
          campaignId: r.campaignId,
          phoneLast4: r.phoneLast4,
          error: r.error,
        });
      }
    }

    if (!dryRun && created > 0) {
      await admin.from("lead_intake_tokens").update({ last_used_at: new Date().toISOString() }).eq("id", tokenRow.id);
    }

    // 201 if any created; 502 if server errors occurred with nothing created (so
    // Clay/Zapier retry); 400 if every item failed validation; 200 if dry_run or
    // all items were already-known duplicates/suppressed.
    const status = dryRun
      ? 200
      : created > 0
        ? 201
        : errors > 0
          ? 502
          : invalid === batchItems.length
            ? 400
            : 200;
    return jsonCors(
      {
        ok: created > 0 || dryRun || (errors === 0 && invalid < batchItems.length),
        dry_run: dryRun,
        summary: { total: batchItems.length, created, duplicates, suppressed, invalid, errors },
        results,
      },
      status,
    );
  }

  // Single-lead payload: skip the optional workspace_integrations lookup
  // when the payload already carries both campaign_id and a plausible phone number.
  const normSingle =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? normalizeInbound(raw as Record<string, unknown>).fields
      : null;
  const hasPlausiblePhone = Boolean(normSingle?.phone && /\d{5,}/.test(normSingle.phone));
  const needsDefaults = !normSingle?.campaign || !hasPlausiblePhone;
  const wsDefaults = needsDefaults
    ? await getWorkspaceInboundDefaults(workspaceId, normSingle?.source ?? sourceHeader)
    : { defaultCampaignId: null, allowUnphoned: false };

  const result = await processInbound({
    admin,
    workspaceId,
    raw,
    ip,
    dryRun,
    sourceHeader,
    defaultCampaignId: wsDefaults.defaultCampaignId,
    allowUnphoned: wsDefaults.allowUnphoned,
  });

  if (!dryRun && !(result.body as { dry_run?: boolean }).dry_run) {
    await logIntakeEvent(admin, {
      workspaceId,
      tokenId: tokenRow.id,
      source: result.source,
      status: result.status,
      outcome: result.outcome,
      leadId: result.leadId,
      campaignId: result.campaignId,
      phoneLast4: result.phoneLast4,
      error: result.error,
    });
    if (result.outcome === "created") {
      await admin.from("lead_intake_tokens").update({ last_used_at: new Date().toISOString() }).eq("id", tokenRow.id);
    }
  }
  return jsonCors(result.body, result.status);
}
