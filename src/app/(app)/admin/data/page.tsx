import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ShieldCheck, Trash2, Upload } from "lucide-react";
import { EmptyState } from "@/components/guide/empty-state";
import { requireProfile } from "@/lib/auth/current-profile";
import { getCurrentWorkspace } from "@/lib/workspace/current";
import { createRealClient } from "@/lib/supabase/real";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { RegisterSourceDialog } from "@/components/leads/register-source-dialog";
import { LeadImporterDialog } from "@/components/leads/lead-importer";
import { EditSourceDialog } from "@/components/leads/edit-source-dialog";
import { UnphonedContacts } from "./unphoned-contacts";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { TableWrap } from "@/components/ui/data-table";
import { UndoImportButton } from "@/components/leads/undo-import-button";
import { loadOwnerOptions } from "@/lib/leads/owners";
import { IMPORT_UNDO_DAYS } from "@/lib/data-delete";

export const metadata: Metadata = { title: "Data" };

const label = (s: string) => s.replace(/_/g, " ");

// Import history filters, read from the address so a filtered view can be
// shared or bookmarked.
type HistorySearch = { tab?: string; from?: string; to?: string; by?: string; source?: string; campaign?: string; status?: string; q?: string };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RUN_STATUSES = ["complete", "running", "failed", "undone"];

// The instant a calendar day (YYYY-MM-DD) starts in the viewer's time zone,
// so "From 14 Dec" means 14 Dec where they are, not in UTC.
function dayStart(day: string, tz: string | null | undefined, addDays = 0): string {
  const utcMidnight = Date.parse(`${day}T00:00:00Z`) + addDays * 86_400_000;
  let zone = "UTC";
  try {
    if (tz) {
      new Intl.DateTimeFormat("en-GB", { timeZone: tz });
      zone = tz;
    }
  } catch {
    zone = "UTC";
  }
  // Offset of the zone at that moment: its wall clock read as UTC, minus UTC.
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(utcMidnight))
      .map((x) => [x.type, x.value]),
  );
  const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return new Date(utcMidnight - (wall - utcMidnight)).toISOString();
}

export default async function DataPage({ searchParams }: { searchParams: Promise<HistorySearch> }) {
  const sp = await searchParams;
  const f = {
    from: sp.from && DATE_RE.test(sp.from) ? sp.from : "",
    to: sp.to && DATE_RE.test(sp.to) ? sp.to : "",
    by: sp.by && UUID_RE.test(sp.by) ? sp.by : "",
    source: sp.source && UUID_RE.test(sp.source) ? sp.source : "",
    campaign: sp.campaign && UUID_RE.test(sp.campaign) ? sp.campaign : "",
    status: sp.status && RUN_STATUSES.includes(sp.status) ? sp.status : "",
    q: (sp.q ?? "").trim().slice(0, 100),
  };
  const filtered = Object.values(f).some(Boolean);
  const profile = await requireProfile();
  if (!["super_admin", "ops_manager", "team_lead", "data_manager"].includes(profile.role)) redirect("/start");
  // Managers and the Data-only role manage sources and imports; team leads look.
  const canManage = ["super_admin", "ops_manager", "data_manager"].includes(profile.role);
  const isManager = ["super_admin", "ops_manager"].includes(profile.role);

  const supabase = await createRealClient();
  const ws = profile.workspace_id;
  const workspace = await getCurrentWorkspace();
  const [
    { data: sources },
    { data: campaigns },
    { data: runs },
    { data: performance },
    { data: agents },
    { data: unphoned },
    owners,
  ] = await Promise.all([
    supabase.from("data_sources").select("*").eq("workspace_id", ws).order("created_at", { ascending: false }),
    supabase.from("campaigns").select("id, name, country").eq("workspace_id", ws).order("name"),
    (() => {
      let q = supabase.from("source_fetch_runs").select("*").eq("workspace_id", ws);
      if (f.from) q = q.gte("started_at", dayStart(f.from, profile.timezone));
      if (f.to) q = q.lt("started_at", dayStart(f.to, profile.timezone, 1));
      if (f.by) q = q.eq("triggered_by", f.by);
      if (f.source) q = q.eq("data_source_id", f.source);
      if (f.campaign) q = q.eq("campaign_id", f.campaign);
      if (f.status) q = q.eq("status", f.status);
      if (f.q) q = q.ilike("params->>filename", `%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
      return q.order("started_at", { ascending: false }).limit(filtered ? 500 : 100);
    })(),
    supabase.from("v_source_performance").select("*").eq("workspace_id", ws).order("leads_loaded", { ascending: false }),
    supabase
      .from("profiles")
      .select("id, full_name")
      .eq("workspace_id", ws)
      .eq("role", "agent")
      .eq("is_active", true)
      .order("full_name"),
    supabase
      .from("unphoned_contacts")
      .select("id, full_name, email, data_source_id, assigned_to, promoted_lead_id")
      .eq("workspace_id", ws)
      .order("created_at", { ascending: false })
      .limit(200),
    canManage ? loadOwnerOptions(supabase, ws) : Promise.resolve([]),
  ]);
  // Everyone who can import (any role), for "Uploaded by".
  const { data: people } = await supabase.from("profiles").select("id, full_name, email").eq("workspace_id", ws).order("full_name");
  const personName = new Map((people ?? []).map((p) => [p.id, p.full_name || p.email || "—"]));
  const uploaderIds = new Set((runs ?? []).map((r) => r.triggered_by).filter(Boolean));
  const uploaders = (people ?? []).filter((p) => uploaderIds.has(p.id) || p.id === f.by);
  const undoCutoff = Date.now() - IMPORT_UNDO_DAYS * 24 * 60 * 60 * 1000;

  const sourceName = new Map((sources ?? []).map((s) => [s.id, s.name]));
  const campaignName = new Map((campaigns ?? []).map((c) => [c.id, c.name]));
  const activeSources = (sources ?? []).filter((s) => s.is_active);
  const noDataYet = (sources ?? []).length === 0 && (runs ?? []).length === 0;

  return (
    <div className="p-4">
      {canManage && (
        <div className="mb-3 flex flex-wrap justify-end gap-2 text-sm">
          <Link href="/admin/leads/trash" className="inline-flex items-center gap-1.5 font-medium text-brand-blue hover:underline">
            <Trash2 className="h-4 w-4" /> Trash
          </Link>
          {isManager && (
            <Link href="/admin/data/privacy" className="inline-flex items-center gap-1.5 font-medium text-brand-blue hover:underline">
              <ShieldCheck className="h-4 w-4" /> Privacy requests
            </Link>
          )}
        </div>
      )}
      <Tabs defaultValue={sp.tab === "history" || filtered ? "history" : "sources"}>
        <TabsList className="mb-4">
          <TabsTrigger value="sources">Sources</TabsTrigger>
          <TabsTrigger value="history">Import history</TabsTrigger>
          <TabsTrigger value="performance">Source performance</TabsTrigger>
          <TabsTrigger value="unphoned">
            Phone-less contacts
            {(unphoned ?? []).filter((u) => !u.promoted_lead_id).length > 0 && (
              <Badge variant="warning" className="ml-1.5">
                {(unphoned ?? []).filter((u) => !u.promoted_lead_id).length}
              </Badge>
            )}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="sources">
          {noDataYet && canManage && (
            <div className="mb-4">
              <EmptyState
                testId="data-empty"
                icon={Upload}
                title="Add your first leads"
                action={
                  <Link
                    href="/admin/import"
                    className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-brand-blue px-4 text-sm font-medium text-white hover:brightness-110"
                  >
                    <Upload className="h-4 w-4" /> Upload leads
                  </Link>
                }
              >
                Upload a CSV or Excel file with one lead per row, then match its columns to Name, Phone number, Company and Email.
                {workspace.require_screening ? " Screen the batch under Compliance so leads can be dialled." : " Assign the leads to agents under Leads and they are ready to dial."}
              </EmptyState>
            </div>
          )}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted">
              {(sources ?? []).length} sources. Every imported lead traces back to one, with a lawful basis on file.
            </p>
            {canManage && (
              <div className="flex gap-2">
                <LeadImporterDialog
                  label="Import vendor file"
                  isManager={isManager}
                  canManageData
                  owners={owners}
                  screeningRequired={workspace.require_screening}
                  campaigns={campaigns ?? []}
                  dataSources={activeSources.map((d) => ({ id: d.id, name: d.name, needsReview: d.lawful_basis === "unspecified" }))}
                />
                <RegisterSourceDialog />
              </div>
            )}
          </div>
          <TableWrap label="Data sources">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-line bg-canvas text-left text-xs text-muted">
                  <th className="px-3 py-2 font-medium">Name</th>
                  <th className="px-3 py-2 font-medium">Type</th>
                  <th className="px-3 py-2 font-medium">Market</th>
                  <th className="px-3 py-2 font-medium">Lawful basis</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  {canManage && (
                    <th className="px-3 py-2 text-right font-medium">
                      <span className="sr-only">Actions</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {(sources ?? []).map((d) => (
                  <tr key={d.id} className="h-[38px] border-b border-line last:border-0">
                    <td className="px-3 py-1.5 font-medium text-ink">{d.name}</td>
                    <td className="px-3 py-1.5 text-xs text-muted">{label(d.source_type)}</td>
                    <td className="px-3 py-1.5 text-xs text-muted">{d.market ?? "—"}</td>
                    <td className="px-3 py-1.5 text-xs text-muted">
                      {d.lawful_basis === "unspecified" ? <Badge variant="warning">Needs review</Badge> : label(d.lawful_basis)}
                    </td>
                    <td className="px-3 py-1.5">
                      {d.is_active ? <Badge variant="confirm">Active</Badge> : <Badge variant="neutral">Inactive</Badge>}
                    </td>
                    {canManage && (
                      <td className="px-3 py-1.5 text-right">
                        <EditSourceDialog source={d} />
                      </td>
                    )}
                  </tr>
                ))}
                {(sources ?? []).length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-3 py-8 text-center text-sm text-muted">
                      No sources registered yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </TableWrap>
        </TabsContent>

        <TabsContent value="history">
          <form method="get" className="mb-3 flex flex-wrap items-end gap-2 text-xs" aria-label="Filter import history">
            <input type="hidden" name="tab" value="history" />
            <label className="flex flex-col gap-1 text-muted">
              From
              <input type="date" name="from" defaultValue={f.from} className="h-8 rounded-md border border-line bg-white px-2 text-ink" />
            </label>
            <label className="flex flex-col gap-1 text-muted">
              To
              <input type="date" name="to" defaultValue={f.to} className="h-8 rounded-md border border-line bg-white px-2 text-ink" />
            </label>
            <label className="flex flex-col gap-1 text-muted">
              Uploaded by
              <select name="by" defaultValue={f.by} className="h-8 rounded-md border border-line bg-white px-2 text-ink">
                <option value="">Anyone</option>
                {uploaders.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.full_name || p.email}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-muted">
              Source
              <select name="source" defaultValue={f.source} className="h-8 rounded-md border border-line bg-white px-2 text-ink">
                <option value="">Any source</option>
                {(sources ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-muted">
              Campaign
              <select name="campaign" defaultValue={f.campaign} className="h-8 rounded-md border border-line bg-white px-2 text-ink">
                <option value="">Any campaign</option>
                {(campaigns ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-muted">
              Status
              <select name="status" defaultValue={f.status} className="h-8 rounded-md border border-line bg-white px-2 text-ink">
                <option value="">Any status</option>
                {RUN_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {st[0].toUpperCase() + st.slice(1)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-muted">
              File name
              <input type="search" name="q" defaultValue={f.q} placeholder="Search files" className="h-8 w-40 rounded-md border border-line bg-white px-2 text-ink" />
            </label>
            <button type="submit" className="h-8 rounded-md bg-brand-blue px-3 font-medium text-white">
              Filter
            </button>
            {filtered && (
              <Link href="/admin/data?tab=history" className="h-8 px-1 leading-8 font-medium text-brand-blue hover:underline">
                Clear
              </Link>
            )}
          </form>
          <p className="mb-3 text-xs text-muted">
            {filtered ? `${(runs ?? []).length} matching import${(runs ?? []).length === 1 ? "" : "s"}${(runs ?? []).length === 500 ? " (first 500)" : ""}.` : "Last 100 imports, across every source."} {canManage ? `An import can be undone for ${IMPORT_UNDO_DAYS} days: what it created goes to the trash.` : ""}
          </p>
          <TableWrap label="Import history">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-line bg-canvas text-left text-xs text-muted">
                  <th className="px-3 py-2 font-medium">Source</th>
                  <th className="px-3 py-2 font-medium">File</th>
                  <th className="px-3 py-2 font-medium">Campaign</th>
                  <th className="px-3 py-2 font-medium">Rows</th>
                  <th className="px-3 py-2 font-medium">Imported</th>
                  <th className="px-3 py-2 font-medium">Rejected</th>
                  <th className="px-3 py-2 font-medium">Phone-less</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">Uploaded by</th>
                  <th className="px-3 py-2 font-medium">Uploaded at</th>
                  {canManage && (
                    <th className="px-3 py-2 text-right font-medium">
                      <span className="sr-only">Actions</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {(runs ?? []).map((r) => (
                  <tr key={r.id} className="h-[38px] border-b border-line last:border-0">
                    <td className="px-3 py-1.5 font-medium text-ink">{sourceName.get(r.data_source_id) ?? "—"}</td>
                    <td className="px-3 py-1.5 text-xs text-muted">
                      {(r.params as { filename?: string } | null)?.filename ?? "—"}
                      {(r.params as { kind?: string } | null)?.kind === "migration" && <Badge variant="blue" className="ml-1.5">Migration</Badge>}
                      {(r.params as { test_run?: boolean } | null)?.test_run && <Badge variant="neutral" className="ml-1.5">Test run</Badge>}
                    </td>
                    <td className="px-3 py-1.5 text-xs text-muted">{r.campaign_id ? campaignName.get(r.campaign_id) ?? "—" : "—"}</td>
                    <td className="px-3 py-1.5 tabular text-muted">{r.records_found}</td>
                    <td className="px-3 py-1.5 tabular text-muted">{r.records_imported}</td>
                    <td className="px-3 py-1.5 tabular text-muted">{r.records_rejected}</td>
                    <td className="px-3 py-1.5 tabular text-muted">{r.records_unphoned}</td>
                    <td className="px-3 py-1.5">
                      {r.status === "complete" && <Badge variant="confirm">Complete</Badge>}
                      {r.status === "running" && <Badge variant="warning">Running</Badge>}
                      {r.status === "undone" && <Badge variant="neutral">Undone</Badge>}
                      {r.status === "failed" && (
                        <span title={r.error ?? ""}>
                          <Badge variant="danger">Failed</Badge>
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-1.5 text-xs text-ink">{r.triggered_by ? personName.get(r.triggered_by) ?? "—" : "Automatic"}</td>
                    <td className="px-3 py-1.5 tabular text-xs text-muted">
                      {fmtDateTime(r.started_at, profile.timezone)}
                    </td>
                    {canManage && (
                      <td className="px-3 py-1.5 text-right">
                        {r.status === "complete" && Date.parse(r.finished_at ?? r.started_at) > undoCutoff && (r.records_imported > 0 || r.records_unphoned > 0) && (
                          <UndoImportButton runId={r.id} label={(r.params as { filename?: string } | null)?.filename ?? "this file"} />
                        )}
                      </td>
                    )}
                  </tr>
                ))}
                {(runs ?? []).length === 0 && (
                  <tr>
                    <td colSpan={canManage ? 11 : 10} className="px-3 py-8 text-center text-sm text-muted">
                      {filtered ? "No imports match these filters." : "No imports yet."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </TableWrap>
        </TabsContent>

        <TabsContent value="performance">
          <p className="mb-3 text-xs text-muted">
            Per source, from first import to conversion. A source with many leads loaded but few passing screening is
            worth revisiting before the next import.
          </p>
          <TableWrap label="Source performance">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-line bg-canvas text-left text-xs text-muted">
                  <th className="px-3 py-2 font-medium">Source</th>
                  <th className="px-3 py-2 font-medium">Loaded</th>
                  <th className="px-3 py-2 font-medium">Screened</th>
                  <th className="px-3 py-2 font-medium">Suppressed</th>
                  <th className="px-3 py-2 font-medium">Worked</th>
                  <th className="px-3 py-2 font-medium">Contacted</th>
                  <th className="px-3 py-2 font-medium">Converted</th>
                  <th className="px-3 py-2 font-medium">Last import</th>
                </tr>
              </thead>
              <tbody>
                {(performance ?? []).map((p) => (
                  <tr key={p.data_source_id} className="h-[38px] border-b border-line last:border-0">
                    <td className="px-3 py-1.5 font-medium text-ink">{p.name}</td>
                    <td className="px-3 py-1.5 tabular text-muted">{p.leads_loaded}</td>
                    <td className="px-3 py-1.5 tabular text-muted">{p.screened_passed}</td>
                    <td className="px-3 py-1.5 tabular text-muted">{p.suppressed}</td>
                    <td className="px-3 py-1.5 tabular text-muted">{p.worked}</td>
                    <td className="px-3 py-1.5 tabular text-muted">{p.contacted}</td>
                    <td className="px-3 py-1.5 tabular text-muted">{p.converted}</td>
                    <td className="px-3 py-1.5 tabular text-xs text-muted">
                      {fmtDate(p.last_import_at, profile.timezone)}
                    </td>
                  </tr>
                ))}
                {(performance ?? []).length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-3 py-8 text-center text-sm text-muted">
                      No sources yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </TableWrap>
        </TabsContent>

        <TabsContent value="unphoned">
          <UnphonedContacts
            canManage={canManage}
            agents={agents ?? []}
            rows={(unphoned ?? []).map((u) => ({
              id: u.id,
              full_name: u.full_name,
              email: u.email,
              source: u.data_source_id ? sourceName.get(u.data_source_id) ?? "—" : "—",
              assigned_to: u.assigned_to,
              promoted: Boolean(u.promoted_lead_id),
            }))}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
