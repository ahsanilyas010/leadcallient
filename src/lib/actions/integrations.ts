"use server";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { parsePhoneNumberWithError } from "libphonenumber-js";
import { requireRealProfile } from "@/lib/auth/current-profile";
import { DATA_ADMIN_ROLES } from "@/lib/auth/roles";
import { createRealClient } from "@/lib/supabase/real";
import { createServiceClient } from "@/lib/supabase/service";
import type { RealJson } from "@/lib/supabase/real-types";
import { countryToRegion } from "@/lib/campaign-options";
import { resolveCountry } from "@/lib/leads/intake-normalize";
import { escapeLikePattern } from "@/lib/leads/intake-process";
import {
  API_KEY_PROVIDERS,
  CONFIG_ONLY_PROVIDERS,
  INTEGRATION_PROVIDERS,
  maskSecretHint,
  type ApiKeyProvider,
  type ConfigOnlyProvider,
  type IntegrationConfig,
  type IntegrationProvider,
  type ProviderContact,
} from "@/lib/integrations/catalog";
import {
  clearWorkspaceIntegration,
  getWorkspaceIntegrationSecret,
  saveWorkspaceIntegrationConfig,
  saveWorkspaceIntegrationSecret,
  touchWorkspaceIntegrationSync,
} from "@/lib/integrations/store";
import { enrichApolloPerson, searchApolloPeople, verifyApolloKey } from "@/lib/integrations/apollo";
import { searchHunterDomain, verifyHunterKey } from "@/lib/integrations/hunter";

const uuid = z.string().uuid();

function refresh() {
  revalidatePath("/admin/integrations");
  revalidatePath("/leadgen/connectors");
  revalidatePath("/admin/leads");
  revalidatePath("/admin/campaigns", "layout");
}

async function verifyWorkspaceCampaign(workspaceId: string, campaignId: string | null | undefined): Promise<string | null> {
  if (!campaignId) return null;
  if (!uuid.safeParse(campaignId).success) return null;
  const admin = createServiceClient();
  const { data } = await admin
    .from("campaigns")
    .select("id")
    .eq("id", campaignId)
    .eq("workspace_id", workspaceId)
    .neq("status", "archived")
    .maybeSingle();
  return data?.id ?? null;
}

export async function connectApiProvider(input: {
  provider: ApiKeyProvider;
  apiKey: string;
  defaultCampaignId?: string | null;
}): Promise<{ ok?: boolean; error?: string; accountLabel?: string | null; creditsRemaining?: number | null }> {
  const profile = await requireRealProfile();
  if (!DATA_ADMIN_ROLES.includes(profile.role)) {
    return { error: "Only admins or data managers can connect external API keys." };
  }
  if (!(API_KEY_PROVIDERS as readonly string[]).includes(input.provider)) {
    return { error: "Unsupported API provider." };
  }
  const key = input.apiKey.trim();
  if (key.length < 8 || key.length > 500) {
    return { error: "Enter a valid API key." };
  }

  let accountLabel: string | null = null;
  let creditsRemaining: number | null = null;

  if (input.provider === "apollo") {
    const check = await verifyApolloKey(key);
    if (!check.ok) return { error: check.error ?? "Apollo API key verification failed." };
  } else {
    const check = await verifyHunterKey(key);
    if (!check.ok) return { error: check.error ?? "Hunter.io API key verification failed." };
    accountLabel = check.accountLabel ?? null;
    creditsRemaining = check.creditsRemaining ?? null;
  }

  let configPatch: IntegrationConfig = {
    account_label: accountLabel,
    credits_remaining: creditsRemaining,
  };
  if (input.defaultCampaignId !== undefined) {
    if (input.defaultCampaignId) {
      const verified = await verifyWorkspaceCampaign(profile.workspace_id, input.defaultCampaignId);
      if (!verified) return { error: "Selected default campaign was not found in your workspace." };
      configPatch = { ...configPatch, default_campaign_id: verified };
    } else {
      configPatch = { ...configPatch, default_campaign_id: null };
    }
  }

  const saved = await saveWorkspaceIntegrationSecret({
    workspaceId: profile.workspace_id,
    provider: input.provider,
    secret: key,
    secretHint: maskSecretHint(key),
    config: configPatch,
    verifiedAt: new Date().toISOString(),
  });
  if (saved.error) return { error: saved.error };

  refresh();
  return { ok: true, accountLabel, creditsRemaining };
}

export async function disconnectApiProvider(provider: IntegrationProvider): Promise<{ ok?: boolean; error?: string }> {
  const profile = await requireRealProfile();
  if (!DATA_ADMIN_ROLES.includes(profile.role)) {
    return { error: "Only admins or data managers can disconnect integrations." };
  }
  if (!(INTEGRATION_PROVIDERS as readonly string[]).includes(provider)) return { error: "Unknown provider." };

  const res = await clearWorkspaceIntegration(profile.workspace_id, provider);
  if (res.error) return { error: res.error };
  refresh();
  return { ok: true };
}

export async function saveProviderDefaults(input: {
  provider: ConfigOnlyProvider;
  defaultCampaignId: string | null;
  allowUnphoned?: boolean;
}): Promise<{ ok?: boolean; error?: string }> {
  const profile = await requireRealProfile();
  if (!DATA_ADMIN_ROLES.includes(profile.role)) {
    return { error: "Only admins or data managers can update integration defaults." };
  }
  if (!(CONFIG_ONLY_PROVIDERS as readonly string[]).includes(input.provider)) {
    return { error: "Defaults can only be configured for push/browser connectors." };
  }

  let verifiedCampaignId: string | null = null;
  if (input.defaultCampaignId) {
    verifiedCampaignId = await verifyWorkspaceCampaign(profile.workspace_id, input.defaultCampaignId);
    if (!verifiedCampaignId) return { error: "Selected campaign was not found in your workspace." };
  }

  const config: IntegrationConfig = {
    default_campaign_id: verifiedCampaignId,
    ...(input.allowUnphoned !== undefined ? { allow_unphoned: Boolean(input.allowUnphoned) } : {}),
  };

  const res = await saveWorkspaceIntegrationConfig({
    workspaceId: profile.workspace_id,
    provider: input.provider,
    config,
  });
  if (res.error) return { error: res.error };
  refresh();
  return { ok: true };
}

export async function searchApolloContactsAction(input: {
  keywords?: string;
  titles?: string;
  domains?: string;
  locations?: string;
  page?: number;
}): Promise<{ ok?: boolean; contacts?: ProviderContact[]; total?: number; error?: string }> {
  const profile = await requireRealProfile();
  if (!DATA_ADMIN_ROLES.includes(profile.role)) return { error: "Not allowed." };

  const apiKey = await getWorkspaceIntegrationSecret(profile.workspace_id, "apollo");
  if (!apiKey) return { error: "Connect your Apollo.io API key first." };

  const splitList = (s?: string) =>
    (s ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean)
      .slice(0, 10);

  const titles = splitList(input.titles);
  const domains = splitList(input.domains);
  const locations = splitList(input.locations);
  const keywords = input.keywords?.trim() || "";

  if (!keywords && titles.length === 0 && domains.length === 0 && locations.length === 0) {
    return { error: "Enter at least one filter (job title, company domain, location, or keyword)." };
  }

  const res = await searchApolloPeople(apiKey, {
    keywords,
    titles,
    domains,
    locations,
    perPage: 25,
    page: input.page ?? 1,
  });
  if (!res.ok) return { error: res.error };
  return { ok: true, contacts: res.contacts, total: res.total };
}

export async function searchHunterContactsAction(input: {
  domain: string;
}): Promise<{ ok?: boolean; contacts?: ProviderContact[]; organization?: string | null; total?: number; error?: string }> {
  const profile = await requireRealProfile();
  if (!DATA_ADMIN_ROLES.includes(profile.role)) return { error: "Not allowed." };

  const apiKey = await getWorkspaceIntegrationSecret(profile.workspace_id, "hunter");
  if (!apiKey) return { error: "Connect your Hunter.io API key first." };

  const res = await searchHunterDomain(apiKey, input.domain, 25);
  if (!res.ok) return { error: res.error };
  return { ok: true, contacts: res.contacts, organization: res.organization, total: res.total };
}

const contactSchema = z.object({
  externalId: z.string().max(200).optional(),
  firstName: z.string().max(80).nullable().optional(),
  lastName: z.string().max(80).nullable().optional(),
  fullName: z.string().max(160).nullable().optional(),
  email: z.string().max(200).nullable().optional(),
  phone: z.string().max(40).nullable().optional(),
  companyPhone: z.string().max(40).nullable().optional(),
  company: z.string().max(120).nullable().optional(),
  title: z.string().max(120).nullable().optional(),
  linkedinUrl: z.string().max(300).nullable().optional(),
  city: z.string().max(80).nullable().optional(),
  region: z.string().max(80).nullable().optional(),
  country: z.string().max(80).nullable().optional(),
  website: z.string().max(300).nullable().optional(),
});

export interface ProviderImportResult {
  ok?: boolean;
  error?: string;
  importedLeads?: number;
  savedContacts?: number;
  duplicates?: number;
  suppressed?: number;
  invalid?: number;
  enrichmentFailed?: number;
  autoAssigned?: number;
}

export async function importProviderContactsAction(input: {
  provider: ApiKeyProvider;
  campaignId: string;
  contacts: ProviderContact[];
  enrichApollo?: boolean;
}): Promise<ProviderImportResult> {
  const profile = await requireRealProfile();
  if (!DATA_ADMIN_ROLES.includes(profile.role)) return { error: "Only admins or data managers can import API contacts." };
  if (!(API_KEY_PROVIDERS as readonly string[]).includes(input.provider)) return { error: "Unsupported provider." };
  if (!uuid.safeParse(input.campaignId).success) return { error: "Choose a campaign." };
  if (!Array.isArray(input.contacts) || input.contacts.length === 0) return { error: "Select at least one contact." };
  if (input.contacts.length > 100) return { error: "Import up to 100 contacts at a time." };

  const ws = profile.workspace_id;
  const supabase = await createRealClient();
  const { data: campaign } = await supabase
    .from("campaigns")
    .select("id, country, status, auto_assign_new")
    .eq("id", input.campaignId)
    .eq("workspace_id", ws)
    .maybeSingle();
  if (!campaign || campaign.status === "archived") return { error: "Campaign not found." };

  // Optional Apollo enrichment (capped at 25 per import). Failures are counted
  // and reported back to the caller rather than silently ignored.
  let workingContacts = input.contacts;
  let enrichmentFailed = 0;
  if (input.provider === "apollo" && input.enrichApollo) {
    const apolloKey = await getWorkspaceIntegrationSecret(ws, "apollo");
    if (apolloKey) {
      const toEnrich = input.contacts.slice(0, 25);
      const rest = input.contacts.slice(25);
      const settled = await Promise.all(toEnrich.map((c) => enrichApolloPerson(apolloKey, c)));
      enrichmentFailed = settled.filter((r) => r.failed).length;
      workingContacts = [...settled.map((r) => r.contact), ...rest];
    }
  }

  let importedLeads = 0;
  let savedContacts = 0;
  let duplicates = 0;
  let suppressed = 0;
  let invalid = 0;

  const seenHashes = new Set<string>();
  const seenEmails = new Set<string>();

  for (const raw of workingContacts) {
    const parsed = contactSchema.safeParse(raw);
    if (!parsed.success) {
      invalid++;
      continue;
    }
    const c = parsed.data;
    const country = resolveCountry(c.country ?? undefined);
    const region = countryToRegion(country || campaign.country);
    const email = c.email && z.string().email().safeParse(c.email).success ? c.email.trim().toLowerCase() : null;
    const fullName = c.fullName || [c.firstName, c.lastName].filter(Boolean).join(" ") || null;

    let phoneE164: string | null = null;
    if (c.phone && c.phone.trim()) {
      try {
        const p = parsePhoneNumberWithError(c.phone.trim(), region as never);
        if (p.isPossible()) phoneE164 = p.number;
      } catch {
        phoneE164 = null;
      }
    }

    // Record lawful basis accurately as legitimate_interest (never fabricate consent_captured_at).
    const custom: Record<string, RealJson> = {
      intake_source: input.provider,
      lawful_basis: "legitimate_interest",
      imported_by: profile.id,
      ...(c.companyPhone ? { company_phone: c.companyPhone } : {}),
      ...(c.linkedinUrl ? { linkedin_url: c.linkedinUrl } : {}),
      ...(c.externalId ? { external_id: c.externalId } : {}),
    };

    if (phoneE164) {
      const hash = createHash("sha256").update(phoneE164).digest("hex");
      if (seenHashes.has(hash)) {
        duplicates++;
        continue;
      }
      seenHashes.add(hash);

      const [{ data: sup }, { data: dup }] = await Promise.all([
        supabase.from("suppression_list").select("id").eq("workspace_id", ws).eq("phone_hash", hash).maybeSingle(),
        supabase
          .from("leads")
          .select("id")
          .eq("workspace_id", ws)
          .eq("campaign_id", campaign.id)
          .eq("phone_hash", hash)
          .limit(1)
          .maybeSingle(),
      ]);
      if (sup) {
        suppressed++;
        continue;
      }
      if (dup) {
        duplicates++;
        continue;
      }

      const { error } = await supabase.from("leads").insert({
        workspace_id: ws,
        campaign_id: campaign.id,
        phone_e164: phoneE164,
        first_name: c.firstName ?? null,
        last_name: c.lastName ?? null,
        full_name: fullName,
        company_name: c.company ?? null,
        job_title: c.title ?? null,
        email,
        website: c.website ?? null,
        city: c.city ?? null,
        region: c.region ?? null,
        country_code: region,
        custom: custom as RealJson,
        source: input.provider,
      });
      if (error) {
        invalid++;
        continue;
      }
      importedLeads++;
    } else if (email) {
      // Require at least a valid email (or direct phone above) so un-enriched
      // search rows with obfuscated names and no contact method are never saved
      // as duplicate-prone junk rows.
      if (seenEmails.has(email)) {
        duplicates++;
        continue;
      }
      const { data: existingContact } = await supabase
        .from("unphoned_contacts")
        .select("id")
        .eq("workspace_id", ws)
        .eq("campaign_id", campaign.id)
        .ilike("email", escapeLikePattern(email))
        .limit(1)
        .maybeSingle();
      if (existingContact) {
        duplicates++;
        continue;
      }
      const { error } = await supabase.from("unphoned_contacts").insert({
        workspace_id: ws,
        campaign_id: campaign.id,
        full_name: fullName,
        email,
        company_name: c.company ?? null,
        city: c.city ?? null,
        country_hint: region,
        custom: {
          ...custom,
          ...(c.title ? { job_title: c.title } : {}),
          ...(c.website ? { website: c.website } : {}),
        } as RealJson,
      });
      if (error) {
        invalid++;
        continue;
      }
      seenEmails.add(email);
      savedContacts++;
    } else {
      invalid++;
    }
  }

  let autoAssigned = 0;
  if (importedLeads > 0 && campaign.auto_assign_new) {
    const { data } = await supabase.rpc("auto_assign_campaign_leads", { p_campaign_id: campaign.id });
    autoAssigned = data ?? 0;
  }

  await touchWorkspaceIntegrationSync(ws, input.provider);
  refresh();

  return {
    ok: true,
    importedLeads,
    savedContacts,
    duplicates,
    suppressed,
    invalid,
    enrichmentFailed,
    autoAssigned,
  };
}
