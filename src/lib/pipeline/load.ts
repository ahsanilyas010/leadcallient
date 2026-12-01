import { createRealClient } from "@/lib/supabase/real";
import type { Database } from "@/lib/supabase/database.generated";
import { STAGES, toRpcFilters, type PipelineFilters } from "./filters";

export type PipelineCard = Database["public"]["Functions"]["pipeline_leads"]["Returns"][number];

export interface PipelineData {
  error?: string;
  cards: PipelineCard[];
  // Matching leads in total (not just the page returned) and per stage.
  total: number;
  stageCounts: Record<string, number>;
}

// One call to pipeline_leads(); the database applies the filters and the
// signed-in person's visibility. Used by the page and the CSV export so both
// always show the same leads.
export async function loadPipeline(filters: PipelineFilters, opts: { limit?: number; offset?: number } = {}): Promise<PipelineData> {
  const supabase = await createRealClient();
  const { data, error } = await supabase.rpc("pipeline_leads", {
    p_filters: toRpcFilters(filters) as never,
    p_limit: opts.limit ?? 500,
    p_offset: opts.offset ?? 0,
  });
  if (error) return { error: error.message, cards: [], total: 0, stageCounts: {} };
  const cards = data ?? [];
  const stageCounts: Record<string, number> = Object.fromEntries(STAGES.map((s) => [s.id, 0]));
  // stage_count is per stage over the whole filtered set, so read it from any card of that stage.
  for (const c of cards) stageCounts[c.display_stage] = Number(c.stage_count);
  return { cards, total: cards.length ? Number(cards[0].total_count) : 0, stageCounts };
}
