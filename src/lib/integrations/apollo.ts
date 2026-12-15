import type { ProviderContact } from "./catalog";

// Apollo.io direct API client + pure response mapper.
// Uses Apollo's current /api/v1/ endpoints and X-Api-Key header authentication.

const APOLLO_BASE = "https://api.apollo.io/api/v1";
const TIMEOUT_MS = 12_000;

export interface ApolloSearchFilters {
  keywords?: string;
  titles?: string[];
  domains?: string[];
  locations?: string[];
  perPage?: number;
  page?: number;
}

interface RawApolloPhone {
  sanitized_number?: string | null;
  raw_number?: string | null;
  number?: string | null;
}

interface RawApolloPerson {
  id?: string;
  first_name?: string | null;
  last_name?: string | null;
  name?: string | null;
  email?: string | null;
  title?: string | null;
  linkedin_url?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  phone_numbers?: RawApolloPhone[] | null;
  sanitized_phone?: string | null;
  organization_name?: string | null;
  organization?: {
    name?: string | null;
    website_url?: string | null;
    primary_domain?: string | null;
    phone?: string | null;
    sanitized_phone?: string | null;
  } | null;
}

function cleanStr(v: unknown, max = 200): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
}

export function mapApolloPerson(raw: RawApolloPerson, fallbackIndex = 0): ProviderContact {
  const firstName = cleanStr(raw.first_name, 80);
  const lastName = cleanStr(raw.last_name, 80);
  const fullName = cleanStr(raw.name, 160) ?? ([firstName, lastName].filter(Boolean).join(" ") || null);

  // Only use the person's own direct phone numbers for phone_e164.
  // Company switchboard numbers are kept separately in companyPhone so
  // per-campaign phone dedupe never collapses colleagues into one lead.
  const directCandidates = [
    ...(raw.phone_numbers ?? []).flatMap((p) => [p?.sanitized_number, p?.raw_number, p?.number]),
    raw.sanitized_phone,
  ];
  const phone = directCandidates.map((p) => cleanStr(p, 40)).find(Boolean) ?? null;
  const companyPhone =
    cleanStr(raw.organization?.sanitized_phone, 40) ?? cleanStr(raw.organization?.phone, 40);

  const rawEmail = cleanStr(raw.email, 200);
  const email = rawEmail && !rawEmail.includes("email_not_unlocked") && rawEmail.includes("@") ? rawEmail : null;

  const website =
    cleanStr(raw.organization?.website_url, 300) ??
    (raw.organization?.primary_domain ? `https://${raw.organization.primary_domain.trim()}` : null);

  return {
    externalId: cleanStr(raw.id, 120) ?? `apollo-${fallbackIndex}`,
    firstName,
    lastName,
    fullName,
    email,
    phone,
    companyPhone,
    company: cleanStr(raw.organization?.name, 120) ?? cleanStr(raw.organization_name, 120),
    title: cleanStr(raw.title, 120),
    linkedinUrl: cleanStr(raw.linkedin_url, 300),
    city: cleanStr(raw.city, 80),
    region: cleanStr(raw.state, 80),
    country: cleanStr(raw.country, 80),
    website,
    source: "apollo",
  };
}

export async function verifyApolloKey(apiKey: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`${APOLLO_BASE}/auth/health`, {
      method: "GET",
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-cache",
        "X-Api-Key": apiKey.trim(),
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, error: "Apollo rejected this API key. Check that the key is active in Apollo Settings → API Keys." };
    }
    if (!res.ok) {
      return { ok: false, error: `Apollo returned HTTP ${res.status}.` };
    }
    const data = (await res.json().catch(() => ({}))) as { is_logged_in?: boolean; healthy?: boolean };
    if (data.is_logged_in === false) {
      return { ok: false, error: "Apollo API key is not authorized." };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? `Could not reach Apollo: ${e.message}` : "Could not reach Apollo." };
  }
}

export async function searchApolloPeople(
  apiKey: string,
  filters: ApolloSearchFilters,
): Promise<{ ok: true; contacts: ProviderContact[]; total: number } | { ok: false; error: string }> {
  const body: Record<string, unknown> = {
    page: Math.max(1, Math.min(filters.page ?? 1, 50)),
    per_page: Math.max(1, Math.min(filters.perPage ?? 25, 50)),
  };
  if (filters.keywords?.trim()) body.q_keywords = filters.keywords.trim();
  if (filters.titles && filters.titles.length > 0) body.person_titles = filters.titles;
  if (filters.domains && filters.domains.length > 0) body.q_organization_domains_list = filters.domains;
  if (filters.locations && filters.locations.length > 0) body.person_locations = filters.locations;

  try {
    const res = await fetch(`${APOLLO_BASE}/mixed_people/api_search`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-cache",
        "X-Api-Key": apiKey.trim(),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, error: "Apollo rejected the API key (check your plan's API search permissions)." };
    }
    if (res.status === 429) {
      return { ok: false, error: "Apollo rate limit reached. Wait a moment and try again." };
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      return { ok: false, error: `Apollo search failed (HTTP ${res.status})${txt ? `: ${txt.slice(0, 140)}` : ""}` };
    }
    const json = (await res.json()) as {
      people?: RawApolloPerson[];
      contacts?: RawApolloPerson[];
      total_entries?: number;
      pagination?: { total_entries?: number };
    };
    const list = [...(json.people ?? []), ...(json.contacts ?? [])];
    const contacts = list.map((p, i) => mapApolloPerson(p, i));
    const total = json.total_entries ?? json.pagination?.total_entries ?? contacts.length;
    return { ok: true, contacts, total };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? `Apollo search error: ${e.message}` : "Apollo search failed." };
  }
}

// Apollo's api_search endpoint omits emails and phone numbers until enriched.
// Synchronous /api/v1/people/match unlocks full names and verified emails
// (phone numbers require Apollo's async reveal webhook and are NOT returned
// synchronously). Returns whether enrichment succeeded so failures aren't silent.
export async function enrichApolloPerson(
  apiKey: string,
  contact: ProviderContact,
): Promise<{ contact: ProviderContact; failed: boolean }> {
  const body: Record<string, unknown> = { reveal_personal_emails: false };
  if (contact.externalId && !contact.externalId.startsWith("apollo-")) body.id = contact.externalId;
  if (contact.firstName) body.first_name = contact.firstName;
  if (contact.lastName) body.last_name = contact.lastName;
  if (contact.company) body.organization_name = contact.company;
  if (contact.linkedinUrl) body.linkedin_url = contact.linkedinUrl;

  try {
    const res = await fetch(`${APOLLO_BASE}/people/match`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-cache",
        "X-Api-Key": apiKey.trim(),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return { contact, failed: true };
    const json = (await res.json()) as { person?: RawApolloPerson | null };
    if (!json.person) return { contact, failed: false };
    const enriched = mapApolloPerson(json.person);
    return {
      failed: false,
      contact: {
        ...contact,
        firstName: enriched.firstName ?? contact.firstName,
        lastName: enriched.lastName ?? contact.lastName,
        fullName: enriched.fullName ?? contact.fullName,
        email: enriched.email ?? contact.email,
        phone: enriched.phone ?? contact.phone,
        companyPhone: enriched.companyPhone ?? contact.companyPhone,
        company: enriched.company ?? contact.company,
        title: enriched.title ?? contact.title,
        linkedinUrl: enriched.linkedinUrl ?? contact.linkedinUrl,
        city: enriched.city ?? contact.city,
        region: enriched.region ?? contact.region,
        country: enriched.country ?? contact.country,
        website: enriched.website ?? contact.website,
      },
    };
  } catch {
    return { contact, failed: true };
  }
}
