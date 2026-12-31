import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceClient } from "@/lib/supabase/service";
import { createRealClient } from "@/lib/supabase/real";

// The WhatsApp tables (migration 135) are not in database.generated.ts until
// `npm run types:gen` is re-run after the migration is applied, so these
// handles are untyped and each reader names the row shape it selected.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Untyped = SupabaseClient<any, "public", any>;

export function waAdmin(): Untyped {
  return createServiceClient() as unknown as Untyped;
}

// As the signed-in person: row-level security decides what they see.
export async function waUser(): Promise<Untyped> {
  return (await createRealClient()) as unknown as Untyped;
}

const MISSING = new Set(["42P01", "PGRST205", "42883", "PGRST202"]);

// True when migration 135 has not been applied to this database yet.
export function isMissingSchema(err: { code?: string } | null | undefined): boolean {
  return Boolean(err?.code && MISSING.has(err.code));
}

// Never log the return value.
export async function whatsappSecrets(connectionId: string): Promise<{ token: string; appSecret: string } | null> {
  const { data, error } = await waAdmin().rpc("get_whatsapp_secrets", { p_connection_id: connectionId });
  const row = (Array.isArray(data) ? data[0] : null) as { access_token: string; app_secret: string } | null;
  if (error || !row?.access_token || !row.app_secret) return null;
  return { token: row.access_token, appSecret: row.app_secret };
}
