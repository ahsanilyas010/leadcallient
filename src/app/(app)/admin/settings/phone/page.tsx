import type { Metadata } from "next";
import { requireRole } from "@/lib/auth/current-profile";
import { createRealClient } from "@/lib/supabase/real";
import { fmtDateTime } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { HEALTH_LABEL, healthOf } from "@/lib/zoom-phone/connections";
import { formatForDisplay } from "@/lib/phone-format";
import { PhoneLineForm, DeleteLineButton } from "./phone-line-form";

export const metadata: Metadata = { title: "Phone lines", robots: { index: false, follow: false } };

const TONE = { good: "confirm", warn: "warning", bad: "danger", idle: "neutral" } as const;

export default async function PhoneLinesPage() {
  const profile = await requireRole(["super_admin", "ops_manager"]);
  const supabase = await createRealClient();
  const [{ data: lines }, { data: health }, { data: teams }, { data: campaigns }] = await Promise.all([
    supabase.from("zoom_phone_connections").select("*").order("created_at"),
    supabase.rpc("phone_connection_health"),
    supabase.from("teams").select("id, name").order("name"),
    supabase.from("campaigns").select("id, name").order("name"),
  ]);
  const healthById = new Map((health ?? []).map((h) => [h.connection_id, h]));
  const teamName = new Map((teams ?? []).map((t) => [t.id, t.name]));
  const campaignName = new Map((campaigns ?? []).map((c) => [c.id, c.name]));

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-ink">Phone lines</h1>
        <p className="mt-1 text-sm text-muted">
          A phone line gives the <strong>Lead gen caller</strong> role its own Zoom Phone setup and caller IDs, kept separate from your other
          roles. Each caller signs in to Zoom once inside the dial pad; nothing is shared with other roles. Zoom bills the call minutes.
        </p>
        <p className="mt-2 text-xs text-muted">
          Before callers can dial, the Zoom admin needs a Zoom Phone licence per caller and the Zoom Phone Smart Embed app installed
          (see Settings &gt; Zoom).
        </p>
      </div>

      <section className="space-y-3">
        {(lines ?? []).length === 0 && (
          <p className="rounded-xl border border-dashed border-line bg-canvas p-4 text-sm text-muted">
            No phone line yet. Lead gen callers can&apos;t dial until you add one below.
          </p>
        )}
        {(lines ?? []).map((l) => {
          const h = healthById.get(l.id);
          const state = healthOf(l, h);
          const info = HEALTH_LABEL[state];
          const scope = l.campaign_id
            ? `Campaign: ${campaignName.get(l.campaign_id) ?? "unknown"}`
            : l.team_id
              ? `Team: ${teamName.get(l.team_id) ?? "unknown"}`
              : "Whole Lead gen caller role";
          return (
            <article key={l.id} className="space-y-3 rounded-2xl border border-line bg-white p-5 shadow-sm" data-testid="phone-line">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-ink">{l.name}</h2>
                  <p className="text-xs text-muted">{scope}</p>
                </div>
                <Badge variant={TONE[info.tone]} title={info.hint}>
                  {info.label}
                </Badge>
              </div>
              <p className="text-xs text-muted">{info.hint}</p>
              <dl className="grid gap-1 text-xs text-muted sm:grid-cols-2">
                <div>
                  Caller IDs:{" "}
                  <span className="tabular text-ink">{l.caller_ids.map((c) => formatForDisplay(c)).join(", ") || "none"}</span>
                </div>
                <div>
                  People: <span className="text-ink">{h?.agents_total ?? 0}</span> · ready{" "}
                  <span className="text-ink">{h?.agents_ready ?? 0}</span>
                </div>
                <div>Last dial pad report: {h?.last_seen_at ? fmtDateTime(h.last_seen_at, profile.timezone) : "none yet"}</div>
              </dl>
              <details className="rounded-lg border border-line px-4 py-3">
                <summary className="disclosure text-sm font-medium text-ink">Edit this line</summary>
                <div className="mt-3 space-y-3">
                  <PhoneLineForm line={l} teams={teams ?? []} campaigns={campaigns ?? []} />
                  <DeleteLineButton id={l.id} />
                </div>
              </details>
            </article>
          );
        })}
      </section>

      <section className="rounded-2xl border border-line bg-white p-6 shadow-sm">
        <h2 className="mb-3 text-sm font-semibold text-ink">Add a phone line</h2>
        <PhoneLineForm teams={teams ?? []} campaigns={campaigns ?? []} />
      </section>
    </div>
  );
}
