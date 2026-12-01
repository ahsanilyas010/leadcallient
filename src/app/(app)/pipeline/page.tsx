import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireRealProfile } from "@/lib/auth/current-profile";
import { createRealClient } from "@/lib/supabase/real";
import { listDispositions } from "@/lib/actions/dial-workspace";
import { filtersFromJson, parseFilters, serializeFilters } from "@/lib/pipeline/filters";
import { loadPipeline } from "@/lib/pipeline/load";
import { PipelineBoard } from "./pipeline-board";
import { PipelineTable } from "./pipeline-table";
import { PipelineToolbar, type SavedView } from "./pipeline-toolbar";

export const metadata: Metadata = { title: "Pipeline", robots: { index: false, follow: false } };

const ROLES = ["super_admin", "ops_manager", "team_lead", "agent", "lead_gen_caller", "data_manager"];

export default async function PipelinePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const profile = await requireRealProfile();
  if (!ROLES.includes(profile.role)) redirect("/start");
  const sp = await searchParams;
  const filters = parseFilters(sp);
  const layout = sp.layout === "table" ? "table" : "board";
  const readOnly = profile.role === "data_manager";
  const canShare = ["super_admin", "ops_manager", "team_lead"].includes(profile.role);

  const supabase = await createRealClient();
  const [data, dispositions, { data: campaigns }, { data: people }, { data: teams }, { data: batches }, { data: savedViews }] = await Promise.all([
    loadPipeline(filters),
    listDispositions(),
    supabase.from("campaigns").select("id, name").order("name"),
    supabase.from("profiles").select("id, full_name, role").eq("is_active", true).in("role", ["agent", "lead_gen_caller", "team_lead"]).order("full_name"),
    supabase.from("teams").select("id, name").order("name"),
    supabase.from("lead_batches").select("id, source, created_at, row_count").order("created_at", { ascending: false }).limit(50),
    supabase.from("lead_views").select("id, name, filters, shared_scope, owner_id").order("name"),
  ]);

  const views: SavedView[] = (savedViews ?? []).map((v) => ({
    id: v.id,
    name: v.name,
    query: serializeFilters(filtersFromJson(v.filters)).toString(),
    scope: v.shared_scope as SavedView["scope"],
    mine: v.owner_id === profile.id,
  }));

  return (
    <div className="space-y-4 p-4 sm:p-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-ink">Pipeline</h1>
        <p className="text-sm text-muted">Every lead by stage. Drag a card to move it, or use the Move menu on the card.</p>
      </div>

      <PipelineToolbar
        filters={filters}
        layout={layout}
        total={data.total}
        campaigns={(campaigns ?? []).map((c) => ({ id: c.id, name: c.name }))}
        agents={(people ?? []).map((p) => ({ id: p.id, name: p.full_name }))}
        teams={(teams ?? []).map((t) => ({ id: t.id, name: t.name }))}
        batches={(batches ?? []).map((b) => ({
          id: b.id,
          name: `${b.source ?? "Import"} · ${new Date(b.created_at).toISOString().slice(0, 10)} · ${b.row_count} rows`,
        }))}
        outcomes={dispositions.map((d) => ({ id: d.code, name: d.label }))}
        views={views}
        canShare={canShare}
      />

      {data.error ? (
        <p className="rounded-xl border border-danger/30 bg-danger-tint p-4 text-sm text-danger" role="alert">
          {data.error}
        </p>
      ) : layout === "table" ? (
        <PipelineTable cards={data.cards} tz={profile.timezone} readOnly={readOnly} />
      ) : (
        <PipelineBoard
          cards={data.cards}
          stageCounts={data.stageCounts}
          tz={profile.timezone}
          readOnly={readOnly}
          dispositions={dispositions.map((d) => ({ code: d.code, label: d.label, target_stage: d.target_stage, requires_note: d.requires_note }))}
        />
      )}
      {data.total > data.cards.length && (
        <p className="text-xs text-muted">
          Showing the first {data.cards.length.toLocaleString("en-GB")} of {data.total.toLocaleString("en-GB")}. Narrow the filters to see the rest, or export the full list.
        </p>
      )}
    </div>
  );
}
