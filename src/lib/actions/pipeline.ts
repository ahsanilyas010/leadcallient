"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireRealProfile } from "@/lib/auth/current-profile";
import { createRealClient } from "@/lib/supabase/real";
import { SETTABLE_STAGES, parseFilters, type PipelineFilters } from "@/lib/pipeline/filters";

const PIPELINE_ROLES = ["super_admin", "ops_manager", "team_lead", "agent", "lead_gen_caller"];

const moveSchema = z.object({
  leadId: z.string().uuid(),
  stage: z.enum(SETTABLE_STAGES as [string, ...string[]]),
  dispositionCode: z.string().regex(/^[a-z0-9_]{1,60}$/).optional(),
  note: z.string().max(2000).optional(),
  dueAt: z.string().datetime({ offset: true }).optional(),
});

// Drag-and-drop: moves a lead to a stage. The database function checks that
// the caller may work this lead, requires an outcome for Won/Lost and a date
// for Callback/Appointment, and writes the stage history, all in one go.
export async function moveLeadStage(input: z.input<typeof moveSchema>): Promise<{ error?: string }> {
  const profile = await requireRealProfile();
  if (!PIPELINE_ROLES.includes(profile.role)) return { error: "You can't move leads." };
  const parsed = moveSchema.safeParse(input);
  if (!parsed.success) return { error: "Check the stage, outcome and date and try again." };
  const v = parsed.data;
  const supabase = await createRealClient();
  const { error } = await supabase.rpc("move_lead_stage", {
    p_lead_id: v.leadId,
    p_stage: v.stage,
    p_disposition_code: v.dispositionCode,
    p_note: v.note,
    p_due_at: v.dueAt,
  });
  if (error) return { error: error.message };
  revalidatePath("/pipeline");
  return {};
}

const viewSchema = z.object({
  name: z.string().trim().min(1, "Give the view a name").max(60),
  query: z.string().max(2000),
  scope: z.enum(["private", "team", "workspace"]),
});

export async function saveView(input: z.input<typeof viewSchema>): Promise<{ error?: string; id?: string }> {
  const profile = await requireRealProfile();
  if (!PIPELINE_ROLES.includes(profile.role)) return { error: "You can't save views." };
  const parsed = viewSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the view and try again." };
  const v = parsed.data;
  // Re-parse the query so only validated filters are ever stored.
  const filters: PipelineFilters = parseFilters(new URLSearchParams(v.query));
  const supabase = await createRealClient();
  let teamId: string | null = null;
  if (v.scope === "team") {
    const { data: me } = await supabase.from("profiles").select("team_id").eq("id", profile.id).maybeSingle();
    teamId = me?.team_id ?? null;
    if (!teamId) return { error: "You aren't on a team, so you can't share a view with one." };
  }
  const { data, error } = await supabase
    .from("lead_views")
    .insert({
      workspace_id: profile.workspace_id,
      owner_id: profile.id,
      name: v.name,
      filters: JSON.parse(JSON.stringify(filters)),
      shared_scope: v.scope,
      team_id: teamId,
    })
    .select("id")
    .single();
  if (error) return { error: "Could not save the view. Sharing a view needs a team lead or manager role." };
  revalidatePath("/pipeline");
  return { id: data.id };
}

export async function deleteView(id: string): Promise<{ error?: string }> {
  await requireRealProfile();
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid view." };
  const supabase = await createRealClient();
  const { error } = await supabase.from("lead_views").delete().eq("id", id);
  if (error) return { error: "Could not delete the view." };
  revalidatePath("/pipeline");
  return {};
}
