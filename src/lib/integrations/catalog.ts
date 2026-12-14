// Client-safe catalog and shared types for LeadCallient external integrations.

export const API_KEY_PROVIDERS = ["apollo", "hunter"] as const;
export const CONFIG_ONLY_PROVIDERS = ["clay", "browser_clipper", "webhook"] as const;
export const INTEGRATION_PROVIDERS = [...API_KEY_PROVIDERS, ...CONFIG_ONLY_PROVIDERS] as const;

export type ApiKeyProvider = (typeof API_KEY_PROVIDERS)[number];
export type ConfigOnlyProvider = (typeof CONFIG_ONLY_PROVIDERS)[number];
export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];

export type IntegrationStatus = "disconnected" | "connected" | "error";

export interface IntegrationConfig {
  default_campaign_id?: string | null;
  allow_unphoned?: boolean;
  account_label?: string | null;
  credits_remaining?: number | null;
}

export interface IntegrationStatusRow {
  provider: IntegrationProvider;
  status: IntegrationStatus;
  secret_hint: string | null;
  config: IntegrationConfig;
  verified_at: string | null;
  last_synced_at: string | null;
  last_error: string | null;
}

export interface ProviderContact {
  externalId: string;
  firstName: string | null;
  lastName: string | null;
  fullName: string | null;
  email: string | null;
  phone: string | null;
  companyPhone?: string | null;
  company: string | null;
  title: string | null;
  linkedinUrl: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
  website: string | null;
  source: IntegrationProvider;
}

export function maskSecretHint(secret: string): string {
  const s = secret.trim();
  if (s.length <= 8) return "••••";
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}
