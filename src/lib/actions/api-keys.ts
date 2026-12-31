"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireProfile } from "@/lib/auth/current-profile";
import { createServiceClient } from "@/lib/supabase/service";
import { API_KEY_ROLES, generateApiKey } from "@/lib/mcp/keys";
import { insertApiKey, isMissingTable, revokeApiKey } from "@/lib/mcp/store";

// Create and revoke the company's API keys for the MCP server. Only super
// admins and ops managers; the plaintext key is returned once.

const MAX_ACTIVE_KEYS = 10;

function allowed(role: string): boolean {
  return (API_KEY_ROLES as readonly string[]).includes(role);
}

async function audit(workspaceId: string, actorId: string, action: string, keyId: string, data: Record<string, unknown>) {
  await createServiceClient()
    .from("audit_log")
    .insert({ actor_id: actorId, workspace_id: workspaceId, action, entity_type: "api_key", entity_id: keyId, after_data: data as never });
}

export async function createApiKey(input: { name: string }): Promise<{ error?: string; key?: string }> {
  const profile = await requireProfile();
  if (!allowed(profile.role)) return { error: "Only an admin or ops manager can create API keys." };
  const name = z.string().trim().min(1).max(80).safeParse(input.name);
  if (!name.success) return { error: "Give the key a name of up to 80 characters, for example \"Claude - Ahsan\"." };

  const admin = createServiceClient() as unknown as { from: (t: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any
  const { count, error: countErr } = await admin
    .from("api_keys")
    .select("id", { count: "exact", head: true })
    .eq("workspace_id", profile.workspace_id)
    .is("revoked_at", null);
  if (countErr) {
    return { error: isMissingTable(countErr) ? "API keys need a database update first (migration 126)." : "Could not create the key." };
  }
  if ((count ?? 0) >= MAX_ACTIVE_KEYS) return { error: `You can have up to ${MAX_ACTIVE_KEYS} active keys. Revoke one first.` };

  const { key, hash, prefix } = generateApiKey();
  const { id, error } = await insertApiKey({
    workspace_id: profile.workspace_id,
    name: name.data,
    key_hash: hash,
    key_prefix: prefix,
    created_by: profile.id,
  });
  if (error || !id) return { error: "Could not create the key." };
  await audit(profile.workspace_id, profile.id, "api_key_created", id, { name: name.data, prefix });
  revalidatePath("/admin/integrations");
  return { key };
}

export async function revokeApiKeyAction(input: { id: string }): Promise<{ error?: string }> {
  const profile = await requireProfile();
  if (!allowed(profile.role)) return { error: "Only an admin or ops manager can revoke API keys." };
  const id = z.string().uuid().safeParse(input.id);
  if (!id.success) return { error: "Unknown key." };
  const { error, found } = await revokeApiKey(profile.workspace_id, id.data, profile.id);
  if (error) return { error: "Could not revoke the key." };
  if (!found) return { error: "That key was not found or is already revoked." };
  await audit(profile.workspace_id, profile.id, "api_key_revoked", id.data, {});
  revalidatePath("/admin/integrations");
  return {};
}
