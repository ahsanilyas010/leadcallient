import type { ProviderContact } from "./catalog";

// Hunter.io direct API client + pure response mapper.

const HUNTER_BASE = "https://api.hunter.io/v2";
const TIMEOUT_MS = 12_000;

interface RawHunterEmail {
  value?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  position?: string | null;
  linkedin?: string | null;
  phone_number?: string | null;
  department?: string | null;
  confidence?: number | null;
}

function cleanStr(v: unknown, max = 200): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
}

export function cleanDomain(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0]
    .split("?")[0]
    .trim();
}

export function mapHunterEmail(
  raw: RawHunterEmail,
  company: string | null,
  domain: string,
  country: string | null,
  fallbackIndex = 0,
): ProviderContact {
  const firstName = cleanStr(raw.first_name, 80);
  const lastName = cleanStr(raw.last_name, 80);
  const fullName = [firstName, lastName].filter(Boolean).join(" ") || null;
  const email = cleanStr(raw.value, 200);
  return {
    externalId: email ?? `hunter-${domain}-${fallbackIndex}`,
    firstName,
    lastName,
    fullName,
    email,
    phone: cleanStr(raw.phone_number, 40),
    company: cleanStr(company, 120) ?? domain,
    title: cleanStr(raw.position, 120),
    linkedinUrl: cleanStr(raw.linkedin, 300),
    city: null,
    region: null,
    country: cleanStr(country, 80),
    website: domain ? `https://${domain}` : null,
    source: "hunter",
  };
}

export async function verifyHunterKey(apiKey: string): Promise<{
  ok: boolean;
  error?: string;
  accountLabel?: string | null;
  creditsRemaining?: number | null;
}> {
  try {
    const url = `${HUNTER_BASE}/account?api_key=${encodeURIComponent(apiKey.trim())}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, error: "Hunter.io rejected this API key. Copy it from hunter.io/api-keys." };
    }
    if (!res.ok) {
      return { ok: false, error: `Hunter.io returned HTTP ${res.status}.` };
    }
    const json = (await res.json()) as {
      data?: {
        email?: string;
        plan_name?: string;
        requests?: { searches?: { available?: number; used?: number } };
      };
    };
    const searches = json.data?.requests?.searches;
    const remaining =
      typeof searches?.available === "number" && typeof searches?.used === "number"
        ? Math.max(0, searches.available - searches.used)
        : null;
    const label = [json.data?.email, json.data?.plan_name].filter(Boolean).join(" · ") || null;
    return { ok: true, accountLabel: label, creditsRemaining: remaining };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? `Could not reach Hunter.io: ${e.message}` : "Could not reach Hunter.io." };
  }
}

export async function searchHunterDomain(
  apiKey: string,
  domainInput: string,
  limit = 25,
): Promise<{ ok: true; contacts: ProviderContact[]; organization: string | null; total: number } | { ok: false; error: string }> {
  const domain = cleanDomain(domainInput);
  if (!domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
    return { ok: false, error: "Enter a valid company domain such as acme.com." };
  }
  const capped = Math.max(1, Math.min(limit, 50));
  const url = `${HUNTER_BASE}/domain-search?domain=${encodeURIComponent(domain)}&limit=${capped}&api_key=${encodeURIComponent(apiKey.trim())}`;

  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, error: "Hunter.io API key is invalid or out of credits." };
    }
    if (res.status === 429) {
      return { ok: false, error: "Hunter.io rate limit reached. Wait a moment and try again." };
    }
    if (!res.ok) {
      return { ok: false, error: `Hunter.io returned HTTP ${res.status}.` };
    }
    const json = (await res.json()) as {
      data?: {
        organization?: string | null;
        country?: string | null;
        emails?: RawHunterEmail[];
      };
      meta?: { results?: number };
    };
    const org = json.data?.organization ?? null;
    const country = json.data?.country ?? null;
    const emails = json.data?.emails ?? [];
    const contacts = emails.map((e, i) => mapHunterEmail(e, org, domain, country, i));
    return { ok: true, contacts, organization: org, total: json.meta?.results ?? contacts.length };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? `Hunter.io search error: ${e.message}` : "Hunter.io search failed." };
  }
}
