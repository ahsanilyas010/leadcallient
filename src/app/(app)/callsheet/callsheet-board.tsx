"use client";

import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { claimLeadForCall, loadCallSheet, type SheetCampaign } from "@/lib/actions/callsheet";
import { startCall } from "@/lib/actions/start-call";
import { PHONE_COPY, usePhone } from "@/components/phone/phone-context";
import type { RealTables } from "@/lib/supabase/real-types";
import {
  BUCKET_HEADING,
  bucketOf,
  buildColumns,
  fmtHeaderDate,
  matchesFilters,
  type Filters,
  type SheetItem,
} from "@/lib/callsheet/derive";
import { LeadCard } from "./lead-card";
import "./call-sheet.css";

type Disposition = RealTables<"dispositions">;
type Chip = "overdue" | "upcoming" | "callbacks" | "never";

const CHIPS: { id: Chip; label: string }[] = [
  { id: "overdue", label: "Overdue" },
  { id: "upcoming", label: "Upcoming" },
  { id: "callbacks", label: "Callbacks" },
  { id: "never", label: "Never contacted" },
];

// Cards drawn per column before "Show more": keeps a few hundred leads quick.
const PAGE = 20;

export function CallSheetBoard({
  initialItems,
  total,
  campaign,
  campaignOptions,
  dispositions,
  timezone,
  emailTemplates,
}: {
  initialItems: SheetItem[];
  // Rows the caller can see in what is loaded: every campaign, or the picked one.
  total: number;
  // The picked campaign from the URL: an id, "none" (no campaign) or "" for the
  // overview of every campaign.
  campaign: string;
  // Every campaign on the caller's sheet with its row count. Empty on a
  // database from before the campaign picker (migration 123).
  campaignOptions: SheetCampaign[];
  dispositions: Disposition[];
  timezone: string;
  emailTemplates: { id: string; name: string }[];
}) {
  const [items, setItems] = useState(initialItems);
  const [now, setNow] = useState(() => Date.now());
  const [q, setQ] = useState("");
  const [chips, setChips] = useState<Set<Chip>>(new Set());
  const [switching, startSwitch] = useTransition();
  const router = useRouter();
  const [shown, setShown] = useState<Record<string, number>>({});
  const [activeId, setActiveId] = useState<string | null>(null);
  const [dialBusy, setDialBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { provider, activeCall, status, problem, prepare, makeCall, clearCall } = usePhone();
  const copy = PHONE_COPY[provider];

  // A router.refresh() (status change, promote, edit dialog) hands us fresh rows.
  useEffect(() => {
    setItems(initialItems);
    setNow(Date.now());
  }, [initialItems]);

  const reload = useCallback(async () => {
    const res = await loadCallSheet(campaign);
    if (res.error) {
      setError(res.error);
      return;
    }
    setItems(res.items);
    setNow(Date.now());
  }, [campaign]);

  // Picking a campaign reloads the sheet with that campaign's leads (the
  // overview only carries the most urgent few of each).
  const pickCampaign = useCallback(
    (id: string) => {
      setShown({});
      startSwitch(() => router.push(id ? `/callsheet?campaign=${encodeURIComponent(id)}` : "/callsheet"));
    },
    [router],
  );

  const patch = useCallback((id: string, p: Partial<SheetItem>) => {
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, ...p } : i)));
  }, []);

  // The campaigns to offer, with how many rows the caller has in each. From the
  // server when it can say (so a campaign shows even when none of its rows are
  // loaded); otherwise from the loaded rows.
  const campaigns = useMemo(() => {
    if (campaignOptions.length > 0) return [...campaignOptions].sort((a, b) => a.name.localeCompare(b.name));
    const m = new Map<string, SheetCampaign>();
    for (const i of items) {
      const id = i.campaign_id ?? "none";
      const c = m.get(id) ?? { id, name: i.campaign_name ?? "No campaign", count: 0 };
      c.count += 1;
      m.set(id, c);
    }
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [campaignOptions, items]);
  const campaignCount = useMemo(() => new Map(campaigns.map((c) => [c.id, c.count])), [campaigns]);
  const pickedName = campaign ? (campaigns.find((c) => c.id === campaign)?.name ?? "this campaign") : null;

  const filters: Filters = useMemo(() => ({ q, campaign, chips }), [q, campaign, chips]);
  const visible = useMemo(() => items.filter((i) => matchesFilters(i, filters, now)), [items, filters, now]);
  const columns = useMemo(() => buildColumns(visible, now), [visible, now]);

  const counts = useMemo(() => {
    let overdue = 0;
    let upcoming = 0;
    for (const i of items) {
      const b = bucketOf(i, now);
      if (b === "overdue") overdue++;
      else if (b === "upcoming") upcoming++;
    }
    return { overdue, upcoming };
  }, [items, now]);

  const callLive = activeCall !== null && activeCall.state !== "ended";

  async function dial(item: SheetItem) {
    setError(null);
    setDialBusy(item.id);
    try {
      // Checked first, so a blocked microphone never uses up a lead.
      const ready = await prepare();
      if (ready.error) {
        setError(ready.error);
        return;
      }
      // Same gate as the dial queue: claim re-checks screening, suppression,
      // roster, cooling-off and calling hours before a number is released.
      const claim = await claimLeadForCall(item.id);
      if (claim.error) {
        setError(claim.error);
        void reload();
        return;
      }
      const res = await startCall(item.id, provider);
      if (res.error || !res.callId || !res.number) {
        setError(res.error ?? "Could not start the call.");
        return;
      }
      clearCall();
      makeCall(res.number, res.callId, res.callerId ?? null, res.legSid ?? null);
      setActiveId(item.id);
    } finally {
      setDialBusy(null);
    }
  }

  function toggleChip(c: Chip) {
    setChips((prev) => {
      const next = new Set(prev);
      if (next.has(c)) next.delete(c);
      else next.add(c);
      return next;
    });
  }

  // Search and the chips only look through the rows that are loaded.
  const narrowing = q.trim() !== "" || chips.size > 0;
  const filtering = narrowing || campaign !== "";
  const pickerBusy = switching || callLive || dialBusy !== null;
  let counter = 0;

  return (
    <div className="callsheet">
      <div className="cs-wrap">
        <div className="cs-head">
          <div>
            <h1>Call sheet</h1>
            <p className="cs-sub">
              {fmtHeaderDate(now, timezone)} · {items.length} item{items.length === 1 ? "" : "s"} · {copy.sheetHint}
            </p>
          </div>
          <div className="cs-summary">
            {counts.overdue > 0 && <span className="tag od">{counts.overdue} overdue</span>}
            {counts.upcoming > 0 && <span className="tag up">{counts.upcoming} upcoming</span>}
            {campaigns.map((c) => (
              <span key={c.id} className="tag">
                {c.name} {c.count}
              </span>
            ))}
          </div>
        </div>

        {total > items.length && (
          <p className="cs-msg err" role="status">
            {campaign
              ? `Showing the ${items.length} most urgent of ${total} in ${pickedName}. The rest appear as you work through these.`
              : campaignOptions.length > 0
                ? `Showing the ${items.length} most urgent of ${total} items, shared between your campaigns. Pick a campaign to load all of its leads.`
                : `Showing the ${items.length} most urgent of ${total} items. Use search or the filters to find the rest, or finish some of these first.`}
          </p>
        )}
        {error && (
          <p className="cs-msg err" role="alert">
            {error}
          </p>
        )}
        {status === "sign-in" && (
          <p className="cs-msg err" role="status">
            Sign in to Zoom in the Zoom Phone panel before dialing. Open the panel from the bar at the bottom right.
          </p>
        )}
        {status === "unavailable" && (
          <p className="cs-msg err" role="status">
            {problem ?? copy.unavailable}
          </p>
        )}

        <div className="cs-filters" role="search">
          <label className="sr-only-cs" htmlFor="cs-q">
            Search the call sheet
          </label>
          <input id="cs-q" className="cs-input" type="search" placeholder="Search name, company, phone or email" value={q} onChange={(e) => setQ(e.target.value)} />
          {(campaigns.length > 1 || campaign !== "") && (
            <>
              <label className="sr-only-cs" htmlFor="cs-campaign">
                Campaign
              </label>
              <select id="cs-campaign" className="cs-select" value={campaign} disabled={pickerBusy} onChange={(e) => pickCampaign(e.target.value)}>
                <option value="">All campaigns</option>
                {campaign !== "" && !campaigns.some((c) => c.id === campaign) && <option value={campaign}>{pickedName}</option>}
                {campaigns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.count})
                  </option>
                ))}
              </select>
              {switching && (
                <span className="cs-sub" role="status">
                  Loading...
                </span>
              )}
            </>
          )}
          {CHIPS.map((c) => (
            <button key={c.id} type="button" className="cs-chip" aria-pressed={chips.has(c.id)} onClick={() => toggleChip(c.id)}>
              {c.label}
            </button>
          ))}
          {filtering && (
            <button
              type="button"
              className="cs-clear"
              onClick={() => {
                setQ("");
                setChips(new Set());
                if (campaign !== "") pickCampaign("");
              }}
            >
              Clear filters
            </button>
          )}
        </div>

        {items.length === 0 && campaign !== "" ? (
          <div className="cs-empty">
            <strong>Nothing in {pickedName} for you</strong>
            None of this campaign&apos;s open leads are assigned to you or unassigned. Pick another campaign, or choose All campaigns.
          </div>
        ) : items.length === 0 ? (
          <div className="cs-empty">
            <strong>Nothing on your call sheet yet</strong>
            Leads appear here once they are assigned to you or sit on a campaign you are on. Ask your manager to upload a list and assign it to you.
          </div>
        ) : visible.length === 0 ? (
          <div className="cs-empty">
            <strong>No matches</strong>
            Nothing on the sheet matches those filters.
          </div>
        ) : (
          <div className="cs-grid">
            {columns.map((col) => {
              const limitHere = shown[col.id] ?? PAGE;
              let drawn = 0;
              // Rows of this campaign that the overview did not load.
              const inCampaign = campaignCount.get(col.id) ?? col.total;
              const notLoaded = campaign === "" && !narrowing && inCampaign > col.total;
              return (
                <section key={col.id} className="col" aria-label={col.name}>
                  <div className="colhead">
                    <h2>{col.name}</h2>
                    <span>
                      {notLoaded ? `${col.total} of ${inCampaign}` : col.total}
                      {col.due > 0 ? ` · ${col.due} due` : ""}
                    </span>
                  </div>
                  {col.groups.map((g) => {
                    const room = limitHere - drawn;
                    if (room <= 0) return null;
                    const slice = g.items.slice(0, room);
                    drawn += slice.length;
                    return (
                      <div key={g.bucket} className="col" style={{ gap: 12 }}>
                        <div className="sub">
                          {BUCKET_HEADING[g.bucket]} · {g.items.length}
                        </div>
                        {slice.map((it) => {
                          counter += 1;
                          return (
                            <LeadCard
                              key={it.id}
                              item={it}
                              n={counter}
                              bucket={g.bucket}
                              tz={timezone}
                              now={now}
                              dispositions={dispositions}
                              emailTemplates={emailTemplates}
                              activeCall={activeCall}
                              isActive={activeId === it.id}
                              dialBusy={dialBusy === it.id}
                              anyCallLive={callLive || dialBusy !== null || status === "on-call"}
                              onDial={dial}
                              onPatch={patch}
                              onOutcomeSaved={(id) => {
                                if (activeId === id) {
                                  setActiveId(null);
                                  clearCall();
                                }
                                void reload();
                              }}
                              onCloseOutcome={() => setActiveId(null)}
                            />
                          );
                        })}
                      </div>
                    );
                  })}
                  {col.total > limitHere && (
                    <button type="button" className="more-col" onClick={() => setShown((s) => ({ ...s, [col.id]: limitHere + PAGE }))}>
                      Show more ({col.total - limitHere} left)
                    </button>
                  )}
                  {notLoaded && col.total <= limitHere && (
                    <button type="button" className="more-col" disabled={pickerBusy} onClick={() => pickCampaign(col.id)}>
                      See all {inCampaign} in {col.name}
                    </button>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
