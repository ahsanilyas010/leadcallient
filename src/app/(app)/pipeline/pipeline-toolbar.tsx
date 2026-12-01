"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Download, LayoutGrid, Rows3, Search, SlidersHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { deleteView, saveView } from "@/lib/actions/pipeline";
import {
  STAGES,
  STARTER_VIEWS,
  chipsFor,
  isEmpty,
  removeChip,
  serializeFilters,
  type AppointmentFilter,
  type ComplianceFilter,
  type NextAction,
  type PipelineFilters,
} from "@/lib/pipeline/filters";

export interface SavedView {
  id: string;
  name: string;
  query: string;
  scope: "private" | "team" | "workspace";
  mine: boolean;
}
type Opt = { id: string; name: string };

const SELECT = "h-9 w-full rounded-md border border-line bg-white px-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand-blue/40";

function MultiCheck({ title, options, selected, onChange }: { title: string; options: Opt[]; selected: string[]; onChange: (v: string[]) => void }) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1 text-xs font-medium text-ink">{title}</legend>
      <div className="max-h-36 space-y-1 overflow-y-auto rounded-md border border-line bg-white p-2">
        {options.length === 0 && <p className="text-xs text-muted">None</p>}
        {options.map((o) => (
          <label key={o.id} className="flex items-center gap-2 text-xs text-ink">
            <input
              type="checkbox"
              checked={selected.includes(o.id)}
              onChange={(e) => onChange(e.target.checked ? [...selected, o.id] : selected.filter((x) => x !== o.id))}
            />
            <span className="truncate">{o.name}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function PipelineToolbar({
  filters,
  layout,
  total,
  campaigns,
  agents,
  teams,
  batches,
  outcomes,
  views,
  canShare,
}: {
  filters: PipelineFilters;
  layout: "board" | "table";
  total: number;
  campaigns: Opt[];
  agents: Opt[];
  teams: Opt[];
  batches: Opt[];
  outcomes: Opt[];
  views: SavedView[];
  canShare: boolean;
}) {
  const router = useRouter();
  const [q, setQ] = useState(filters.q ?? "");
  const [saving, setSaving] = useState(false);
  const [viewName, setViewName] = useState("");
  const [scope, setScope] = useState<"private" | "team" | "workspace">("private");
  const [pending, start] = useTransition();

  const href = (f: PipelineFilters, l = layout) => {
    const sp = serializeFilters(f);
    if (l === "table") sp.set("layout", "table");
    const s = sp.toString();
    return `/pipeline${s ? `?${s}` : ""}`;
  };
  const apply = (f: PipelineFilters) => router.push(href(f));
  const set = <K extends keyof PipelineFilters>(k: K, v: PipelineFilters[K] | undefined | "") => {
    const next = { ...filters };
    if (v === undefined || v === "" || (Array.isArray(v) && v.length === 0)) delete next[k];
    else next[k] = v as PipelineFilters[K];
    apply(next);
  };
  const names = {
    campaign: Object.fromEntries(campaigns.map((c) => [c.id, c.name])),
    agent: Object.fromEntries(agents.map((a) => [a.id, a.name])),
    team: Object.fromEntries(teams.map((t) => [t.id, t.name])),
  };
  const chips = chipsFor(filters, names);
  const tri = (v: boolean | undefined) => (v === undefined ? "" : v ? "1" : "0");
  const parseTri = (s: string) => (s === "" ? undefined : s === "1");
  const exportHref = `/api/pipeline/export${serializeFilters(filters).toString() ? `?${serializeFilters(filters).toString()}` : ""}`;

  function save() {
    start(async () => {
      const res = await saveView({ name: viewName, query: serializeFilters(filters).toString(), scope });
      if (res.error) toast.error(res.error);
      else {
        toast.success("View saved.");
        setSaving(false);
        setViewName("");
        router.refresh();
      }
    });
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <form
          className="relative min-w-52 flex-1"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            set("q", q.trim());
          }}
        >
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted" aria-hidden />
          <Input aria-label="Search company, contact, phone or email" placeholder="Search company, contact, phone, email" className="pl-8" value={q} onChange={(e) => setQ(e.target.value)} />
        </form>

        <label className="sr-only" htmlFor="views">
          Saved views
        </label>
        <select
          id="views"
          className="h-9 rounded-md border border-line bg-white px-2 text-sm"
          value=""
          onChange={(e) => {
            const v = e.target.value;
            if (!v) return;
            const starter = STARTER_VIEWS.find((s) => s.id === v);
            if (starter) return apply(starter.filters);
            const saved = views.find((s) => s.id === v);
            if (saved) router.push(`/pipeline${saved.query ? `?${saved.query}` : ""}`);
          }}
        >
          <option value="">Views…</option>
          <optgroup label="Ready-made">
            {STARTER_VIEWS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </optgroup>
          {views.length > 0 && (
            <optgroup label="Saved">
              {views.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {s.scope !== "private" ? ` (${s.scope === "team" ? "team" : "everyone"})` : ""}
                </option>
              ))}
            </optgroup>
          )}
        </select>

        <div className="inline-flex overflow-hidden rounded-md border border-line" role="group" aria-label="Layout">
          <Button variant={layout === "board" ? "primary" : "secondary"} size="sm" className="rounded-none" onClick={() => router.push(href(filters, "board"))} aria-pressed={layout === "board"}>
            <LayoutGrid className="size-4" aria-hidden /> Board
          </Button>
          <Button variant={layout === "table" ? "primary" : "secondary"} size="sm" className="rounded-none" onClick={() => router.push(href(filters, "table"))} aria-pressed={layout === "table"}>
            <Rows3 className="size-4" aria-hidden /> Table
          </Button>
        </div>
        <a href={exportHref} className="inline-flex h-8 items-center gap-1 rounded-md border border-line bg-white px-2.5 text-xs font-medium text-ink hover:bg-canvas">
          <Download className="size-4" aria-hidden /> Export CSV
        </a>
      </div>

      <details className="rounded-xl border border-line bg-white">
        <summary className="flex cursor-pointer items-center gap-2 px-3 py-2 text-sm font-medium text-ink">
          <SlidersHorizontal className="size-4" aria-hidden /> Filters
        </summary>
        <div className="grid gap-4 border-t border-line p-3 sm:grid-cols-2 lg:grid-cols-4">
          <MultiCheck title="Stage" options={STAGES.map((s) => ({ id: s.id, name: s.label }))} selected={filters.stage ?? []} onChange={(v) => set("stage", v)} />
          <MultiCheck title="Outcome" options={outcomes} selected={filters.disposition ?? []} onChange={(v) => set("disposition", v)} />
          <MultiCheck title="Campaign" options={[{ id: "none", name: "No campaign" }, ...campaigns]} selected={filters.campaign ?? []} onChange={(v) => set("campaign", v)} />
          <MultiCheck title="Agent" options={[{ id: "unassigned", name: "Unassigned" }, ...agents]} selected={filters.agent ?? []} onChange={(v) => set("agent", v)} />
          {teams.length > 0 && <MultiCheck title="Team" options={teams} selected={filters.team ?? []} onChange={(v) => set("team", v)} />}
          <MultiCheck title="Import batch" options={batches} selected={filters.batch ?? []} onChange={(v) => set("batch", v)} />
          <MultiCheck
            title="Compliance"
            options={[
              { id: "screened", name: "Screened" },
              { id: "suppressed", name: "On suppression list" },
              { id: "outside_window", name: "Outside calling hours" },
            ]}
            selected={filters.compliance ?? []}
            onChange={(v) => set("compliance", v as ComplianceFilter[])}
          />
          <div className="space-y-3">
            <label className="block text-xs font-medium text-ink">
              Next action
              <select className={`${SELECT} mt-1`} value={filters.next_action ?? ""} onChange={(e) => set("next_action", (e.target.value || undefined) as NextAction | undefined)}>
                <option value="">Any</option>
                <option value="overdue">Overdue</option>
                <option value="today">Due today</option>
                <option value="upcoming">Upcoming</option>
                <option value="none">None</option>
              </select>
            </label>
            <label className="block text-xs font-medium text-ink">
              Appointment
              <select className={`${SELECT} mt-1`} value={filters.appointment ?? ""} onChange={(e) => set("appointment", (e.target.value || undefined) as AppointmentFilter | undefined)}>
                <option value="">Any</option>
                <option value="any">Has an appointment</option>
                <option value="overdue">Overdue</option>
                <option value="to_confirm">Upcoming, to confirm</option>
              </select>
            </label>
          </div>
          <div className="space-y-3">
            <label className="block text-xs font-medium text-ink">
              Quiet for at least (days)
              <Input type="number" min={0} max={9999} className="mt-1" value={filters.quiet_days ?? ""} onChange={(e) => set("quiet_days", e.target.value === "" ? undefined : Number(e.target.value))} />
            </label>
            <label className="block text-xs font-medium text-ink">
              Attempts at least
              <Input type="number" min={0} max={999} className="mt-1" value={filters.attempts_min ?? ""} onChange={(e) => set("attempts_min", e.target.value === "" ? undefined : Number(e.target.value))} />
            </label>
            <label className="flex items-center gap-2 text-xs text-ink">
              <input type="checkbox" checked={!!filters.at_limit} onChange={(e) => set("at_limit", e.target.checked ? true : undefined)} /> At the attempt limit
            </label>
          </div>
          <div className="space-y-3">
            {(["has_phone", "has_email", "has_website"] as const).map((k) => (
              <label key={k} className="block text-xs font-medium text-ink">
                {k === "has_phone" ? "Phone" : k === "has_email" ? "Email" : "Website"}
                <select className={`${SELECT} mt-1`} value={tri(filters[k])} onChange={(e) => set(k, parseTri(e.target.value))}>
                  <option value="">Any</option>
                  <option value="1">Has one</option>
                  <option value="0">Missing</option>
                </select>
              </label>
            ))}
          </div>
          <div className="space-y-3">
            <label className="block text-xs font-medium text-ink">
              Last contact from
              <Input type="date" className="mt-1" value={filters.last_contact_from ?? ""} onChange={(e) => set("last_contact_from", e.target.value || undefined)} />
            </label>
            <label className="block text-xs font-medium text-ink">
              Last contact to
              <Input type="date" className="mt-1" value={filters.last_contact_to ?? ""} onChange={(e) => set("last_contact_to", e.target.value || undefined)} />
            </label>
          </div>
        </div>
      </details>

      <div className="flex flex-wrap items-center gap-2" aria-live="polite">
        <span className="text-sm font-medium text-ink" data-testid="result-count">
          {total.toLocaleString("en-GB")} {total === 1 ? "lead" : "leads"}
        </span>
        {chips.map((c) => (
          <button
            key={c.key}
            type="button"
            onClick={() => apply(removeChip(filters, c.key))}
            className="inline-flex items-center gap-1 rounded-full border border-line bg-white px-2.5 py-1 text-xs text-ink hover:bg-canvas"
            aria-label={`Remove filter ${c.label}`}
          >
            {c.label} <X className="size-3" aria-hidden />
          </button>
        ))}
        {!isEmpty(filters) && (
          <>
            <button type="button" className="text-xs font-medium text-brand-blue hover:underline" onClick={() => apply({})}>
              Clear all
            </button>
            <button type="button" className="text-xs font-medium text-brand-blue hover:underline" onClick={() => setSaving((s) => !s)}>
              Save as a view
            </button>
          </>
        )}
      </div>

      {saving && (
        <div className="flex flex-wrap items-end gap-2 rounded-xl border border-line bg-white p-3">
          <label className="text-xs font-medium text-ink">
            View name
            <Input className="mt-1 w-56" value={viewName} maxLength={60} onChange={(e) => setViewName(e.target.value)} />
          </label>
          <label className="text-xs font-medium text-ink">
            Who can see it
            <select className={`${SELECT} mt-1 w-44`} value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}>
              <option value="private">Just me</option>
              {canShare && <option value="team">My team</option>}
              {canShare && <option value="workspace">Everyone</option>}
            </select>
          </label>
          <Button onClick={save} disabled={pending || !viewName.trim()}>
            Save view
          </Button>
          <Button variant="ghost" onClick={() => setSaving(false)}>
            Cancel
          </Button>
        </div>
      )}

      {views.some((v) => v.mine) && (
        <details className="text-xs text-muted">
          <summary className="cursor-pointer">Manage my saved views</summary>
          <ul className="mt-2 space-y-1">
            {views
              .filter((v) => v.mine)
              .map((v) => (
                <li key={v.id} className="flex items-center gap-2">
                  <span className="text-ink">{v.name}</span>
                  <button
                    type="button"
                    className="text-danger hover:underline"
                    onClick={() =>
                      start(async () => {
                        const res = await deleteView(v.id);
                        if (res.error) toast.error(res.error);
                        else router.refresh();
                      })
                    }
                  >
                    Delete
                  </button>
                </li>
              ))}
          </ul>
        </details>
      )}
    </div>
  );
}
