"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireRole } from "@/lib/auth/current-profile";
import { createRealClient } from "@/lib/supabase/real";
import { SETTABLE_STAGES } from "@/lib/pipeline/filters";

export interface OutcomeState {
  error?: string;
  ok?: boolean;
  message?: string;
}

const stageOrNone = z
  .string()
  .transform((v) => (v === "" ? null : v))
  .pipe(z.enum(SETTABLE_STAGES as [string, ...string[]]).nullable());

const schema = z.object({
  id: z
    .string()
    .transform((v) => (v === "" ? null : v))
    .pipe(z.string().uuid().nullable()),
  label: z.string().trim().min(2, "Give the outcome a name").max(60),
  outcome_group: z.enum(["connect", "no_connect", "conversion", "dnc"]),
  target_stage: stageOrNone,
  email_template_id: z
    .string()
    .transform((v) => (v === "" ? null : v))
    .pipe(z.string().uuid().nullable()),
});

function slug(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 50);
}

// Add or edit one of THIS workspace's own outcomes. The built-in ones can't be
// edited (see setBuiltInOutcome for hiding or re-mapping them).
export async function saveOutcome(_prev: OutcomeState, formData: FormData): Promise<OutcomeState> {
  const profile = await requireRole(["super_admin", "ops_manager"]);
  const parsed = schema.safeParse({
    id: formData.get("id") ?? "",
    label: formData.get("label"),
    outcome_group: formData.get("outcome_group"),
    target_stage: formData.get("target_stage") ?? "",
    email_template_id: formData.get("email_template_id") ?? "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const v = parsed.data;
  const flag = (k: string) => formData.get(k) === "on";

  const setsDnc = flag("sets_dnc") || v.outcome_group === "dnc";
  const row = {
    label: v.label,
    outcome_group: v.outcome_group,
    target_stage: v.target_stage,
    email_template_id: v.email_template_id,
    requires_note: flag("requires_note"),
    requires_datetime: flag("requires_datetime") || v.target_stage === "callback" || v.target_stage === "appointment_set",
    requires_followup: flag("requires_datetime") || v.target_stage === "callback" || v.target_stage === "appointment_set",
    counts_as_attempt: flag("counts_as_attempt"),
    sets_dnc: setsDnc,
    is_terminal: v.target_stage === "won" || v.target_stage === "lost" || setsDnc,
    is_active: flag("is_active"),
  };
  const supabase = await createRealClient();
  const { error } = v.id
    ? await supabase.from("dispositions").update(row).eq("id", v.id).eq("workspace_id", profile.workspace_id)
    : await supabase.from("dispositions").insert({ ...row, workspace_id: profile.workspace_id, code: `x_${slug(v.label)}`, sort: 400 });
  if (error) {
    if (error.code === "23505") return { error: "You already have an outcome with that name." };
    return { error: "Could not save the outcome." };
  }
  revalidatePath("/admin/settings/outcomes");
  return { ok: true, message: v.id ? "Saved." : "Outcome added." };
}

export async function deleteOutcome(id: string): Promise<{ error?: string }> {
  const profile = await requireRole(["super_admin", "ops_manager"]);
  if (!z.string().uuid().safeParse(id).success) return { error: "Invalid outcome." };
  const supabase = await createRealClient();
  const { error } = await supabase.from("dispositions").delete().eq("id", id).eq("workspace_id", profile.workspace_id);
  if (error) {
    // Calls that used it still point at it; turn it off instead.
    return { error: "This outcome has been used on calls, so it can't be deleted. Turn it off instead." };
  }
  revalidatePath("/admin/settings/outcomes");
  return {};
}

// Hide a built-in outcome from the picker, or send it to a different stage,
// for this workspace only. The shared row itself is never touched.
export async function setBuiltInOutcome(dispositionId: string, hidden: boolean, stageOverride: string | null): Promise<{ error?: string }> {
  const profile = await requireRole(["super_admin", "ops_manager"]);
  const ok = z.object({ id: z.string().uuid(), stage: stageOrNone.nullable() }).safeParse({ id: dispositionId, stage: stageOverride ?? "" });
  if (!ok.success) return { error: "Invalid outcome or stage." };
  const supabase = await createRealClient();
  const { error } = await supabase.from("workspace_disposition_settings").upsert(
    {
      workspace_id: profile.workspace_id,
      disposition_id: dispositionId,
      hidden,
      target_stage_override: ok.data.stage,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "workspace_id,disposition_id" },
  );
  if (error) return { error: "Could not save the change." };
  revalidatePath("/admin/settings/outcomes");
  return {};
}
