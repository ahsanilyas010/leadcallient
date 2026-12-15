import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { parsePhoneNumberWithError } from "libphonenumber-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { RealDatabase, RealJson } from "@/lib/supabase/real-types";
import { countryToRegion } from "@/lib/campaign-options";
import { captureException } from "@/lib/error-tracking";
import { maskPhone, normalizeInbound, phoneLast4, resolveCountry } from "@/lib/leads/intake-normalize";

// Shared brain of the inbound lead webhook: POST /api/leads/inbound and the
// dry-run tester both call this so dry runs match live deliveries exactly.
// Per-delivery consent (`consent: true` + `consent_text`) is ALWAYS mandatory
// and can never be bypassed by workspace defaults.

type Admin = SupabaseClient<RealDatabase>;

export type IntakeOutcome = "created" | "duplicate" | "suppressed" | "invalid" | "error";

export interface InboundCampaignRow {
  id: string;
  name: string;
  code: string | null;
  country: string | null;
  status: string;
}

export interface IntakeResult {
  status: number;
  body: Record<string, unknown>;
  outcome: IntakeOutcome;
  source: string;
  leadId?: string;
  campaignId?: string;
  phoneLast4?: string | null;
  // Message for the delivery log (never contains a phone number).
  error?: string;
}

const emailSchema = z.string().email().max(200);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Escape PostgreSQL ILIKE wildcards (`\`, `%`, `_`) so exact case-insensitive
// email lookups never falsely match `a_b@x.com` against `aXb@x.com`.
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

function bad(message: string, source: string, extra: Partial<IntakeResult> = {}): IntakeResult {
  return { status: 400, body: { error: message }, outcome: "invalid", source, error: message, ...extra };
}

export async function processInbound(opts: {
  admin: Admin;
  workspaceId: string;
  raw: unknown;
  ip: string;
  dryRun: boolean;
  // Optional X-Lead-Source header; the body's `source` wins when present.
  sourceHeader?: string | null;
  // Optional default campaign routing (never overrides consent).
  defaultCampaignId?: string | null;
  allowUnphoned?: boolean;
  // Optional pre-fetched workspace campaigns (avoids N+1 queries in batch mode).
  preloadedCampaigns?: InboundCampaignRow[];
}): Promise<IntakeResult> {
  const { admin, workspaceId, ip } = opts;

  if (!opts.raw || typeof opts.raw !== "object" || Array.isArray(opts.raw)) {
    return bad("Body must be a JSON object.", "webhook");
  }
  const rawObj = opts.raw as Record<string, unknown>;
  const n = normalizeInbound(rawObj);
  const f = n.fields;
  const header = normalizeInbound({ source: opts.sourceHeader ?? undefined }).fields.source;
  const rawSource = f.source ?? header ?? "webhook";
  // Migration 108 reserves 'upload' for file batches with a data_source_id;
  // webhook leads never use that word so they can't trip leads_upload_requires_source.
  const source = rawSource === "upload" ? "webhook" : rawSource;
  const dryRun = opts.dryRun || n.dryRun;
  const allowUnphoned = Boolean(opts.allowUnphoned) || rawObj.allow_unphoned === true || rawObj.allow_unphoned === "true";

  const campaignInput = f.campaign || opts.defaultCampaignId || undefined;

  if (n.honeypot) {
    return { status: 200, body: { ok: true }, outcome: "invalid", source, error: "honeypot field filled" };
  }

  const dry = (r: IntakeResult): IntakeResult => {
    if (!dryRun) return r;
    return {
      ...r,
      status: r.outcome === "created" ? 200 : r.status,
      body: {
        ok: r.outcome === "created",
        dry_run: true,
        would: r.outcome,
        would_status: r.status,
        ...(r.outcome === "created" ? { message: "Valid. Nothing was saved (dry run)." } : { error: r.error }),
        source,
        mapped_fields: n.mapped,
        custom_fields: n.unmapped,
        lead: {
          first_name: f.first_name ?? null,
          last_name: f.last_name ?? null,
          email: f.email ?? null,
          company_name: f.company_name ?? null,
          job_title: f.job_title ?? null,
          phone: maskPhone(f.phone),
          city: f.city ?? null,
          region: f.region ?? null,
          country: f.country ?? null,
        },
      },
    };
  };

  // Strict per-delivery consent requirement — never bypassed by defaults.
  if (f.consent !== true || !f.consent_text || f.consent_text.length < 5 || f.consent_text.length > 2000) {
    return dry(
      bad(
        "A consent confirmation (consent: true) and its exact text (consent_text) are required.",
        source,
        { phoneLast4: phoneLast4(f.phone) },
      ),
    );
  }
  if (!campaignInput) {
    return dry(bad("campaign_id (or campaign / campaign_code) is required.", source, { phoneLast4: phoneLast4(f.phone) }));
  }
  const hasPhone = Boolean(f.phone && f.phone.length >= 5 && f.phone.length <= 40);
  if (!hasPhone && !allowUnphoned) {
    return dry(bad("A phone number is required (phone / mobile / phone_number / direct_phone).", source));
  }
  if (!hasPhone && allowUnphoned && !f.first_name && !f.last_name && !f.company_name && !f.email) {
    return dry(bad("Provide a phone number, or at least a name, company, or email.", source));
  }
  if (f.email && !emailSchema.safeParse(f.email).success) {
    return dry(bad("Invalid email.", source, { phoneLast4: phoneLast4(f.phone) }));
  }

  try {
    const campaigns =
      opts.preloadedCampaigns ??
      (
        await admin
          .from("campaigns")
          .select("id, name, code, country, status")
          .eq("workspace_id", workspaceId)
          .limit(500)
      ).data ??
      [];
    const want = campaignInput.trim();
    const wl = want.toLowerCase();
    const campaign =
      (UUID.test(want) ? campaigns.find((c) => c.id.toLowerCase() === wl) : undefined) ??
      campaigns.find((c) => c.code && c.code.toLowerCase() === wl) ??
      campaigns.find((c) => c.name.toLowerCase() === wl);
    if (!campaign || campaign.status === "archived") {
      return dry(bad("Unknown campaign.", source, { phoneLast4: phoneLast4(f.phone) }));
    }

    const country = resolveCountry(f.country);
    const region = countryToRegion(country || campaign.country);

    // Optional contact-without-phone path: targeted case-insensitive lookup
    // with escaped ILIKE wildcards + limit(1) (no row-cap limit on large campaigns).
    if (!hasPhone && allowUnphoned) {
      const fullName = [f.first_name, f.last_name].filter(Boolean).join(" ") || null;
      const emailLower = f.email ? f.email.trim().toLowerCase() : null;
      if (emailLower) {
        const { data: dupContact } = await admin
          .from("unphoned_contacts")
          .select("id")
          .eq("workspace_id", workspaceId)
          .eq("campaign_id", campaign.id)
          .is("deleted_at", null)
          .ilike("email", escapeLikePattern(emailLower))
          .limit(1)
          .maybeSingle();
        if (dupContact) {
          return dry({
            status: 409,
            body: { error: "This contact already exists in the campaign." },
            outcome: "duplicate",
            source,
            campaignId: campaign.id,
            phoneLast4: null,
            error: "contact already exists in the campaign",
          });
        }
      }
      if (dryRun) {
        return dry({ status: 201, body: {}, outcome: "created", source, campaignId: campaign.id, phoneLast4: null });
      }
      const custom: Record<string, RealJson> = {
        ...n.custom,
        ...(f.job_title ? { job_title: f.job_title } : {}),
        ...(f.linkedin_url ? { linkedin_url: f.linkedin_url } : {}),
        consent_text: f.consent_text,
        consent_captured_at: new Date().toISOString(),
        submitted_ip: ip,
        intake_source: source,
      };
      const { data: contact, error: cErr } = await admin
        .from("unphoned_contacts")
        .insert({
          workspace_id: workspaceId,
          campaign_id: campaign.id,
          full_name: fullName,
          email: emailLower,
          company_name: f.company_name || null,
          city: f.city || null,
          country_hint: region,
          custom: custom as RealJson,
        })
        .select("id")
        .single();
      if (cErr || !contact) {
        captureException(cErr ?? new Error("unphoned contact insert returned no row"), { route: "/api/leads/inbound", workspaceId });
        return {
          status: 500,
          body: { error: "Could not accept this contact." },
          outcome: "error",
          source,
          campaignId: campaign.id,
          error: cErr?.message ?? "insert failed",
        };
      }
      return {
        status: 201,
        body: { ok: true, contact_id: contact.id, kind: "unphoned_contact" },
        outcome: "created",
        source,
        campaignId: campaign.id,
        phoneLast4: null,
      };
    }

    let phoneE164: string;
    try {
      const p = parsePhoneNumberWithError(f.phone!, region as never);
      if (!p.isPossible()) throw new Error("invalid");
      phoneE164 = p.number;
    } catch {
      return dry(bad("Phone number is not valid.", source, { campaignId: campaign.id, phoneLast4: phoneLast4(f.phone) }));
    }
    const last4 = phoneLast4(phoneE164);

    const hash = createHash("sha256").update(phoneE164).digest("hex");
    const [{ data: suppressed }, { data: duplicate }] = await Promise.all([
      admin.from("suppression_list").select("id").eq("workspace_id", workspaceId).eq("phone_hash", hash).maybeSingle(),
      admin
        .from("leads")
        .select("id")
        .eq("workspace_id", workspaceId)
        .eq("campaign_id", campaign.id)
        .eq("phone_hash", hash)
        .is("deleted_at", null)
        .limit(1)
        .maybeSingle(),
    ]);
    if (suppressed) {
      return dry({
        status: 422,
        body: { error: "This number can't be accepted." },
        outcome: "suppressed",
        source,
        campaignId: campaign.id,
        phoneLast4: last4,
        error: "number is on the suppression list",
      });
    }
    if (duplicate) {
      return dry({
        status: 409,
        body: { error: "This lead already exists in the campaign." },
        outcome: "duplicate",
        source,
        campaignId: campaign.id,
        phoneLast4: last4,
        error: "lead already exists in the campaign",
      });
    }

    if (dryRun) {
      return dry({ status: 201, body: {}, outcome: "created", source, campaignId: campaign.id, phoneLast4: last4 });
    }

    const custom: Record<string, RealJson> = {
      ...n.custom,
      ...(f.linkedin_url ? { linkedin_url: f.linkedin_url } : {}),
      consent_text: f.consent_text,
      consent_captured_at: new Date().toISOString(),
      submitted_ip: ip,
      intake_source: source,
    };

    const { data: lead, error } = await admin
      .from("leads")
      .insert({
        workspace_id: workspaceId,
        campaign_id: campaign.id,
        phone_e164: phoneE164,
        first_name: f.first_name || null,
        last_name: f.last_name || null,
        company_name: f.company_name || null,
        job_title: f.job_title || null,
        email: f.email || null,
        address_line1: f.address_line1 || null,
        city: f.city || null,
        region: f.region || null,
        postcode: f.postcode || null,
        country_code: region,
        custom: custom as RealJson,
        source,
      })
      .select("id")
      .single();
    if (error || !lead) {
      captureException(error ?? new Error("lead insert returned no row"), { route: "/api/leads/inbound", workspaceId });
      return {
        status: 500,
        body: { error: "Could not accept this submission." },
        outcome: "error",
        source,
        campaignId: campaign.id,
        phoneLast4: last4,
        error: error?.message?.replace(/\+?\d[\d\s().-]{6,}\d/g, "[number]") ?? "insert failed",
      };
    }
    return {
      status: 201,
      body: { ok: true, lead_id: lead.id },
      outcome: "created",
      source,
      leadId: lead.id,
      campaignId: campaign.id,
      phoneLast4: last4,
    };
  } catch (err) {
    captureException(err, { route: "/api/leads/inbound", workspaceId });
    return {
      status: 500,
      body: { error: "Could not accept this submission." },
      outcome: "error",
      source,
      error: "unexpected error",
    };
  }
}

export async function logIntakeEvent(
  admin: Admin,
  e: {
    workspaceId: string;
    tokenId?: string | null;
    source: string | null;
    status: number;
    outcome: IntakeOutcome | "unauthorized";
    leadId?: string | null;
    campaignId?: string | null;
    phoneLast4?: string | null;
    error?: string | null;
  },
): Promise<void> {
  try {
    await admin.from("lead_intake_events").insert({
      workspace_id: e.workspaceId,
      token_id: e.tokenId ?? null,
      source: e.source,
      http_status: e.status,
      outcome: e.outcome,
      lead_id: e.leadId ?? null,
      campaign_id: e.campaignId ?? null,
      phone_last4: e.phoneLast4 && /^[0-9]{1,4}$/.test(e.phoneLast4) ? e.phoneLast4 : null,
      error: e.error ? e.error.slice(0, 300) : null,
    });
  } catch (err) {
    captureException(err, { route: "/api/leads/inbound", where: "logIntakeEvent" });
  }
}
