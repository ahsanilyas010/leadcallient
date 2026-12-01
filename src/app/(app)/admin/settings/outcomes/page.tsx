import type { Metadata } from "next";
import { requireRole } from "@/lib/auth/current-profile";
import { createRealClient } from "@/lib/supabase/real";
import { Badge } from "@/components/ui/badge";
import { STAGE_LABEL } from "@/lib/pipeline/filters";
import { BuiltInRow, DeleteOutcomeButton, OutcomeForm } from "./outcomes-client";

export const metadata: Metadata = { title: "Outcomes", robots: { index: false, follow: false } };

export default async function OutcomesPage() {
  const profile = await requireRole(["super_admin", "ops_manager"]);
  const supabase = await createRealClient();
  const [{ data: all }, { data: settings }, { data: templates }] = await Promise.all([
    supabase.from("dispositions").select("*").order("sort"),
    supabase.from("workspace_disposition_settings").select("disposition_id, hidden, target_stage_override"),
    supabase.from("email_templates").select("id, name").eq("approved", true).order("name"),
  ]);
  const byId = new Map((settings ?? []).map((s) => [s.disposition_id, s]));
  const builtIn = (all ?? []).filter((d) => d.workspace_id === null);
  const custom = (all ?? []).filter((d) => d.workspace_id === profile.workspace_id);
  const tpl = (templates ?? []).map((t) => ({ id: t.id, name: t.name }));

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-ink">Outcomes</h1>
        <p className="mt-1 text-sm text-muted">
          What a caller can record at the end of a call. Each outcome says which pipeline stage the lead moves to, whether it needs a date or
          note, whether it uses up an attempt, and whether it sends an email or adds the number to the do-not-call list.
        </p>
      </div>

      <section className="rounded-2xl border border-line bg-white p-6 shadow-sm">
        <h2 className="mb-3 text-sm font-semibold text-ink">Add an outcome</h2>
        <OutcomeForm templates={tpl} />
      </section>

      {custom.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-ink">Your outcomes</h2>
          {custom.map((d) => (
            <article key={d.id} className="space-y-2 rounded-2xl border border-line bg-white p-5 shadow-sm" data-testid="custom-outcome">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-ink">{d.label}</h3>
                <div className="flex gap-1.5">
                  {!d.is_active && <Badge variant="neutral">Off</Badge>}
                  <Badge variant="blue">{d.target_stage ? STAGE_LABEL[d.target_stage] : "Stays in stage"}</Badge>
                </div>
              </div>
              <details className="rounded-lg border border-line px-4 py-3">
                <summary className="disclosure text-sm font-medium text-ink">Edit</summary>
                <div className="mt-3 space-y-3">
                  <OutcomeForm outcome={d} templates={tpl} />
                  <DeleteOutcomeButton id={d.id} />
                </div>
              </details>
            </article>
          ))}
        </section>
      )}

      <section className="space-y-2">
        <h2 className="text-sm font-semibold text-ink">Built-in outcomes</h2>
        <p className="text-xs text-muted">These are shared by every workspace. You can hide one here or send it to a different stage; the original is never changed.</p>
        <ul className="divide-y divide-line rounded-2xl border border-line bg-white">
          {builtIn.map((d) => (
            <BuiltInRow
              key={d.id}
              id={d.id}
              label={d.label}
              defaultStage={d.target_stage}
              hidden={byId.get(d.id)?.hidden ?? false}
              stageOverride={byId.get(d.id)?.target_stage_override ?? null}
            />
          ))}
        </ul>
      </section>
    </div>
  );
}
