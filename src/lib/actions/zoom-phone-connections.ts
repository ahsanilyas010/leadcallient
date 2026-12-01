"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireRole } from "@/lib/auth/current-profile";
import { createRealClient } from "@/lib/supabase/real";
import { toE164 } from "@/lib/phone-format";

export interface PhoneConnectionState {
  error?: string;
  ok?: boolean;
  message?: string;
}

const uuidOrEmpty = z
  .string()
  .trim()
  .transform((v) => (v === "" ? null : v))
  .pipe(z.string().uuid().nullable());

const schema = z.object({
  id: uuidOrEmpty,
  name: z.string().trim().min(1, "Give the line a name").max(80),
  team_id: uuidOrEmpty,
  campaign_id: uuidOrEmpty,
  zoom_account_label: z.string().trim().max(120).optional(),
  caller_ids: z.string().max(2000),
  default_caller_id: z.string().trim().max(30).optional(),
});

// Accepts a pasted list (commas, spaces or new lines) and returns clean E.164.
function parseCallerIds(raw: string): { ids: string[] } | { error: string } {
  const parts = raw
    .split(/[\s,;]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const ids: string[] = [];
  for (const p of parts) {
    if (!p.startsWith("+")) return { error: `"${p}" needs the country code, like +44 20 7183 8750.` };
    const r = toE164(p, "GB");
    if (!r.ok) return { error: `"${p}" isn't a valid phone number (${r.reason}).` };
    if (!ids.includes(r.e164)) ids.push(r.e164);
  }
  if (ids.length > 25) return { error: "A line can have up to 25 caller IDs." };
  return { ids };
}

export async function saveConnection(_prev: PhoneConnectionState, formData: FormData): Promise<PhoneConnectionState> {
  const profile = await requireRole(["super_admin", "ops_manager"]);
  const parsed = schema.safeParse({
    id: formData.get("id") ?? "",
    name: formData.get("name"),
    team_id: formData.get("team_id") ?? "",
    campaign_id: formData.get("campaign_id") ?? "",
    zoom_account_label: formData.get("zoom_account_label") ?? "",
    caller_ids: formData.get("caller_ids") ?? "",
    default_caller_id: formData.get("default_caller_id") ?? "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const v = parsed.data;

  const ids = parseCallerIds(v.caller_ids);
  if ("error" in ids) return { error: ids.error };

  let defaultId: string | null = null;
  if (v.default_caller_id) {
    const d = toE164(v.default_caller_id, "GB");
    if (!d.ok || !v.default_caller_id.startsWith("+")) return { error: "The default caller ID isn't a valid number." };
    if (!ids.ids.includes(d.e164)) return { error: "The default caller ID must be one of the caller IDs above." };
    defaultId = d.e164;
  }
  if (!defaultId && ids.ids.length > 0) defaultId = ids.ids[0];

  const supabase = await createRealClient();
  const row = {
    name: v.name,
    role: "lead_gen_caller" as const,
    team_id: v.team_id,
    campaign_id: v.campaign_id,
    zoom_account_label: v.zoom_account_label || null,
    caller_ids: ids.ids,
    default_caller_id: defaultId,
    enabled: formData.get("enabled") === "on",
    updated_at: new Date().toISOString(),
  };
  const { error } = v.id
    ? await supabase.from("zoom_phone_connections").update(row).eq("id", v.id)
    : await supabase.from("zoom_phone_connections").insert({ ...row, workspace_id: profile.workspace_id, created_by: profile.id });
  if (error) {
    if (error.code === "23505") return { error: "There is already a line for that role, team and campaign." };
    return { error: "Could not save the line." };
  }
  revalidatePath("/admin/settings/phone");
  revalidatePath("/admin/integrations");
  return { ok: true, message: v.id ? "Saved." : "Phone line added." };
}

export async function deleteConnection(id: string): Promise<{ error?: string }> {
  await requireRole(["super_admin", "ops_manager"]);
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid line." };
  const supabase = await createRealClient();
  const { error } = await supabase.from("zoom_phone_connections").delete().eq("id", id);
  if (error) return { error: "Could not delete the line." };
  revalidatePath("/admin/settings/phone");
  revalidatePath("/admin/integrations");
  return {};
}

// What the signed-in caller's own line looks like, for the dial screen header.
export async function getMyPhoneLine(campaignId?: string | null): Promise<{ name: string; callerId: string | null } | null> {
  const supabase = await createRealClient();
  const { data } = await supabase.rpc("resolve_phone_connection", { p_campaign_id: campaignId ?? undefined });
  const c = data?.[0];
  return c ? { name: c.name, callerId: c.default_caller_id ?? c.caller_ids[0] ?? null } : null;
}

// Called by the dial pad as its state changes. Failure is never user-visible:
// health reporting must not get in the way of calling.
export async function reportPhoneStatus(status: string, error?: string): Promise<void> {
  const supabase = await createRealClient();
  await supabase.rpc("report_phone_status", { p_status: status, p_error: error ?? undefined });
}
