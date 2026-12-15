import "server-only";
import { createServiceClient } from "@/lib/supabase/service";
import { captureException } from "@/lib/error-tracking";
import type {
  ApiKeyProvider,
  ConfigOnlyProvider,
  IntegrationConfig,
  IntegrationProvider,
  IntegrationStatus,
  IntegrationStatusRow,
} from "./catalog";

// Server-only Vault-backed store for workspace_integrations (migration 125).
// Uses an untyped service handle until `npm run types:gen` is re-run after
// migration 125 is applied, and degrades gracefully ONLY on exact Postgres /
// PostgREST missing-relation/missing-function codes.

interface UntypedAdmin {
  from: (table: string) => {
    select: (cols: string) => {
      eq: (col: string, val: string) => {
        eq: (col: string, val: string) => {
          maybeSingle: () => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
        };
        order: (col: string) => Promise<{ data: unknown[] | null; error: { code?: string; message?: string } | null }>;
      };
    };
    update: (patch: Record<string, unknown>) => {
      eq: (col: string, val: string) => {
        eq: (col: string, val: string) => Promise<{ error: { code?: string; message?: string } | null }>;
      };
    };
  };
  rpc: (
    fn: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
}

function rawAdmin(): UntypedAdmin {
  return createServiceClient() as unknown as UntypedAdmin;
}

const MISSING_SCHEMA_CODES = new Set(["42P01", "PGRST205", "42883", "PGRST202"]);

function isMissingRelation(err: { code?: string; message?: string } | null | undefined): boolean {
  return Boolean(err?.code && MISSING_SCHEMA_CODES.has(err.code));
}

export async function listWorkspaceIntegrations(workspaceId: string): Promise<{
  rows: IntegrationStatusRow[];
  migrationPending: boolean;
}> {
  const { data, error } = await rawAdmin()
    .from("workspace_integrations")
    .select("provider, status, secret_hint, config, verified_at, last_synced_at, last_error")
    .eq("workspace_id", workspaceId)
    .order("provider");

  if (error) {
    if (isMissingRelation(error)) return { rows: [], migrationPending: true };
    throw new Error(error.message ?? "Could not load workspace integrations.");
  }

  const rows: IntegrationStatusRow[] = (data ?? []).map((raw) => {
    const r = raw as Record<string, unknown>;
    return {
      provider: r.provider as IntegrationProvider,
      status: (r.status as IntegrationStatus) ?? "disconnected",
      secret_hint: (r.secret_hint as string | null) ?? null,
      config: ((r.config as IntegrationConfig | null) ?? {}) as IntegrationConfig,
      verified_at: (r.verified_at as string | null) ?? null,
      last_synced_at: (r.last_synced_at as string | null) ?? null,
      last_error: (r.last_error as string | null) ?? null,
    };
  });
  return { rows, migrationPending: false };
}

export async function saveWorkspaceIntegrationSecret(input: {
  workspaceId: string;
  provider: ApiKeyProvider;
  secret: string;
  secretHint: string;
  config?: IntegrationConfig;
  verifiedAt: string;
}): Promise<{ error?: string; migrationPending?: boolean }> {
  const { error } = await rawAdmin().rpc("set_workspace_integration_secret", {
    p_workspace_id: input.workspaceId,
    p_provider: input.provider,
    p_secret: input.secret,
    p_secret_hint: input.secretHint,
    p_status: "connected",
    p_config: input.config ?? {},
    p_verified_at: input.verifiedAt,
    p_last_error: null,
  });
  if (error) {
    if (isMissingRelation(error)) {
      return {
        migrationPending: true,
        error: "Apply migration 125 in Supabase first to save API keys.",
      };
    }
    return { error: error.message ?? "Could not save integration." };
  }
  return {};
}

export async function saveWorkspaceIntegrationConfig(input: {
  workspaceId: string;
  provider: ConfigOnlyProvider;
  config: IntegrationConfig;
}): Promise<{ error?: string; migrationPending?: boolean }> {
  const { error } = await rawAdmin().rpc("set_workspace_integration_config", {
    p_workspace_id: input.workspaceId,
    p_provider: input.provider,
    p_config: input.config,
  });
  if (error) {
    if (isMissingRelation(error)) {
      return {
        migrationPending: true,
        error: "Apply migration 125 in Supabase first to save default settings.",
      };
    }
    return { error: error.message ?? "Could not save integration defaults." };
  }
  return {};
}

export async function getWorkspaceIntegrationSecret(
  workspaceId: string,
  provider: ApiKeyProvider,
): Promise<string | null> {
  const { data, error } = await rawAdmin().rpc("get_workspace_integration_secret", {
    p_workspace_id: workspaceId,
    p_provider: provider,
  });
  if (error || typeof data !== "string" || !data.trim()) return null;
  return data;
}

export async function clearWorkspaceIntegration(
  workspaceId: string,
  provider: IntegrationProvider,
): Promise<{ error?: string }> {
  const { error } = await rawAdmin().rpc("clear_workspace_integration", {
    p_workspace_id: workspaceId,
    p_provider: provider,
  });
  if (error && !isMissingRelation(error)) {
    return { error: error.message ?? "Could not disconnect integration." };
  }
  return {};
}

export async function touchWorkspaceIntegrationSync(
  workspaceId: string,
  provider: IntegrationProvider,
): Promise<void> {
  await rawAdmin()
    .from("workspace_integrations")
    .update({ last_synced_at: new Date().toISOString() })
    .eq("workspace_id", workspaceId)
    .eq("provider", provider);
}

// Returns only non-compliance routing defaults (default campaign + unphoned
// preference). Never overrides per-delivery consent requirements, and NEVER
// throws on transient DB errors so inbound deliveries carrying their own
// campaign_id stay resilient.
export async function getWorkspaceInboundDefaults(
  workspaceId: string,
  source: unknown,
): Promise<{
  defaultCampaignId: string | null;
  allowUnphoned: boolean;
}> {
  try {
    const { rows } = await listWorkspaceIntegrations(workspaceId);
    const byProvider = new Map(rows.map((r) => [r.provider, r.config]));
    const src = typeof source === "string" ? source.trim().toLowerCase() : "";
    const specific =
      src === "clay"
        ? byProvider.get("clay")
        : src === "browser_clipper" || src === "clipper" || src === "extension"
          ? byProvider.get("browser_clipper")
          : undefined;
    const fallback = byProvider.get("webhook");

    return {
      defaultCampaignId: specific?.default_campaign_id || fallback?.default_campaign_id || null,
      allowUnphoned: Boolean(specific?.allow_unphoned ?? fallback?.allow_unphoned ?? false),
    };
  } catch (err) {
    captureException(err, { where: "getWorkspaceInboundDefaults", workspaceId });
    return { defaultCampaignId: null, allowUnphoned: false };
  }
}
