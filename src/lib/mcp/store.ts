import "server-only";
import { createServiceClient } from "@/lib/supabase/service";

// Server-only access to api_keys (migration 126). Untyped until migration 126
// is applied and `npm run types:gen` is re-run; every query here names the
// workspace explicitly because the service role bypasses row-level security.

export interface ApiKeyRow {
  id: string;
  workspace_id: string;
  name: string;
  key_prefix: string;
  scopes: string[];
  created_by: string | null;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

type PgErr = { code?: string; message?: string } | null;

interface Untyped {
  from: (table: string) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

function admin(): Untyped {
  return createServiceClient() as unknown as Untyped;
}

const MISSING = new Set(["42P01", "PGRST205"]);
export function isMissingTable(err: PgErr): boolean {
  return Boolean(err?.code && MISSING.has(err.code));
}

const PUBLIC_COLS = "id, workspace_id, name, key_prefix, scopes, created_by, created_at, last_used_at, revoked_at";

export async function listApiKeys(workspaceId: string): Promise<{ rows: ApiKeyRow[]; migrationPending: boolean }> {
  const { data, error } = (await admin()
    .from("api_keys")
    .select(PUBLIC_COLS)
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })) as { data: ApiKeyRow[] | null; error: PgErr };
  if (error) {
    if (isMissingTable(error)) return { rows: [], migrationPending: true };
    throw new Error(error.message ?? "Could not load API keys.");
  }
  return { rows: data ?? [], migrationPending: false };
}

export async function insertApiKey(row: {
  workspace_id: string;
  name: string;
  key_hash: string;
  key_prefix: string;
  created_by: string;
}): Promise<{ id?: string; error?: PgErr }> {
  const { data, error } = (await admin()
    .from("api_keys")
    .insert({ ...row, scopes: ["read"] })
    .select("id")
    .single()) as { data: { id: string } | null; error: PgErr };
  if (error) return { error };
  return { id: data?.id };
}

export async function revokeApiKey(workspaceId: string, id: string, by: string): Promise<{ error?: PgErr; found: boolean }> {
  const { data, error } = (await admin()
    .from("api_keys")
    .update({ revoked_at: new Date().toISOString(), revoked_by: by })
    .eq("id", id)
    .eq("workspace_id", workspaceId)
    .is("revoked_at", null)
    .select("id")) as { data: { id: string }[] | null; error: PgErr };
  if (error) return { error, found: false };
  return { found: (data ?? []).length > 0 };
}

export async function findActiveKeyByHash(
  hash: string,
): Promise<{ id: string; workspace_id: string; scopes: string[]; name: string } | null> {
  const { data, error } = (await admin()
    .from("api_keys")
    .select("id, workspace_id, scopes, name")
    .eq("key_hash", hash)
    .is("revoked_at", null)
    .maybeSingle()) as { data: { id: string; workspace_id: string; scopes: string[]; name: string } | null; error: PgErr };
  if (error) return null;
  return data;
}

export async function touchApiKey(id: string): Promise<void> {
  await admin().from("api_keys").update({ last_used_at: new Date().toISOString() }).eq("id", id);
}
